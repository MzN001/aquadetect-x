"""Hydraulic calculations: the EPANET solver, leaks, valves, the pump and the network graph."""
import os
import tempfile

import numpy as np
import pytest
import wntr

from app.network.model import leak_node
from app.sim.demand import DemandModel, DemandSampler
from app.sim.epanet import HydraulicModel, build_wntr_model
from app.sim.plant import Fault, Plant
from app.sim.pump import pump_efficiency, pump_power_kw


def test_ids_in_network_json_exist_in_the_epanet_model(net):
    wn = build_wntr_model(net)
    links, nodes = set(wn.link_name_list), set(wn.node_name_list)
    for p in net.pipes:
        assert f"{p['id']}~a" in links and f"{p['id']}~b" in links, p["id"]
        assert leak_node(p["id"]) in nodes
    for n in net.nodes:
        assert n["id"] in nodes
    for v in net.prvs:
        assert v["id"] in links
    assert net.pump["id"] in links
    for v in net.isolation_valves:
        assert v["pipe"] in net.pipe_by_id
    for s in net.sensors:
        target = s["target"]["id"]
        assert target in (net.pipe_by_id if s["target"]["type"] == "pipe" else net.node_by_id)


def test_toolkit_solution_matches_wntr_epanet_simulator(net, model):
    demand = DemandModel(net).expected(12 * 60)
    wn = build_wntr_model(net, demands_lps=dict(zip(net.demand_nodes, demand)))
    tmp = tempfile.mkdtemp(prefix="aqx_test_")
    res = wntr.sim.EpanetSimulator(wn).run_sim(file_prefix=os.path.join(tmp, "x"), version=2.2)
    pressure = res.node["pressure"].iloc[0]
    flow = res.link["flowrate"].iloc[0] * 1000.0
    model.set_demands(demand)
    sol = model.solve()
    assert sol.code == 0
    for i, n in enumerate(net.nodes):
        if n["kind"] != "reservoir":
            assert abs(pressure[n["id"]] - sol.node_p[i]) < 2e-3
    for i, p in enumerate(net.pipes):
        assert abs(flow[p["id"] + "~a"] - sol.pipe_qa[i]) < 2e-4


def test_mass_balance_and_emitter_law(net, model):
    demand = DemandModel(net).expected(11 * 60)
    model.set_demands(demand)
    coeff = 0.03
    model.set_emitters({"P-07-D3": coeff})
    sol = model.solve()
    assert sol.total_leak > 0.05
    # inflow = delivered demand + leak
    assert abs(sol.pump_q - sol.total_delivered - sol.total_leak) < 1e-4
    # q = C * p^0.5 at the leak junction
    p = model.leak_node_pressure("P-07-D3")
    assert sol.total_leak == pytest.approx(coeff * np.sqrt(p), rel=1e-3)
    assert sol.unserved == pytest.approx(0.0, abs=1e-6)


def test_leak_flow_falls_when_pump_speed_falls(net, model):
    model.set_demands(DemandModel(net).expected(12 * 60))
    model.set_emitters({"P-09-CA": 0.03})
    flows, heads = [], []
    for speed in (0.92, 0.88, 0.84):
        model.set_pump_speed(speed)
        s = model.solve()
        flows.append(s.total_leak)
        heads.append(s.pump_head)
    assert flows[0] > flows[1] > flows[2]
    assert heads[0] > heads[1] > heads[2]


def test_closing_a_feed_valve_cuts_off_the_groups_behind_it(net, model):
    demand = DemandModel(net).expected(12 * 60)
    model.set_demands(demand)
    model.set_emitters({"P-07-D3": 0.03})
    model.set_valves({"V-07-CB": "closed"})
    sol = model.solve()
    for nid in ("D-07-2", "D-07-3"):
        assert sol.delivered[net.demand_index[nid]] == 0.0
        assert not sol.served[net.demand_index[nid]]
    assert sol.total_leak == 0.0                       # the leak sits behind the closed valve
    assert sol.delivered[net.demand_index["D-07-1"]] == pytest.approx(demand[net.demand_index["D-07-1"]], rel=1e-3)
    # opening the cross-connection back-feeds the tee, and with it the leaking branch
    model.set_valves({"V-07-CB": "closed", "V-07-XC": "open"})
    sol = model.solve()
    assert sol.served[net.demand_index["D-07-3"]] and sol.total_leak > 0.05


def test_pump_power_formula_agrees_with_epanet(net, model):
    model.set_demands(DemandModel(net).expected(12 * 60))
    sol = model.solve()
    w = net.hyd["water"]
    # EPANET reports power with its default 75 % global efficiency and unit-weight 9.81 kN/m3
    ours = w["density_kg_m3"] * w["g_m_s2"] * (sol.pump_q / 1000.0) * sol.pump_head / 0.75 / 1000.0
    assert ours == pytest.approx(model.pump_energy_epanet(), rel=0.01)
    eta = pump_efficiency(sol.pump_q, sol.pump_speed, net.pump)
    assert net.pump["efficiency"]["min_efficiency"] <= eta <= net.pump["efficiency"]["bep_efficiency"]
    power = pump_power_kw(sol.pump_q, sol.pump_head, sol.pump_speed, net.pump, w)
    assert power == pytest.approx(ours * 0.75 / (eta * net.pump["motor_drive_efficiency"]), rel=1e-6)
    assert 0.5 < power < 6.0


def test_service_pressures_are_sane_through_the_day(net, model):
    dm = DemandModel(net)
    idx = [net.node_index[d] for d in net.demand_nodes]
    limit = net.constraints["min_service_pressure_m"]
    for hour in (3, 8, 12, 16, 20):
        model.set_demands(dm.expected(hour * 60))
        sol = model.solve()
        p = sol.node_p[idx]
        assert sol.code == 0 and sol.unserved < 1e-6
        assert p.min() >= limit + 5.0                              # margin above the hard minimum
        assert sol.node_p.max() <= net.constraints["max_pressure_m"]
        assert model.velocities(sol).max() <= net.constraints["max_velocity_mps"]
        top = [p[net.demand_index[f"D-11-{k}"]] for k in (1, 2, 3, 4)]
        assert 15.0 <= min(top) <= 30.0
        for v in net.prvs:                                          # PRV levels sit at their setting
            tee = net.pipe_by_id[v["pipe"]]["to"]
            assert sol.node_p[net.node_index[tee]] == pytest.approx(v["setting_m"], abs=0.3)


def test_night_flows_converge_under_demand_noise(net):
    plant = Plant(net, demand_seed=99, keep=4)
    bad = 0
    for k in range(120):                                            # 22:00 to 08:00
        rec = plant.step(22 * 60 + k * 5.0)
        if rec.solution.code in (1, 2) or rec.pump_head < 40:
            bad += 1
    plant.close()
    assert bad == 0


def test_plant_leak_is_sized_at_injection_and_uses_its_own_position(net):
    plant = Plant(net, demand_seed=3, keep=8)
    for k in range(3):
        plant.step(540 + 5.0 * k)
    plant.inject(Fault("leak", "P-07-D3", 0.2, fraction=0.3), 555.0)
    rec = plant.step(555.0)
    assert rec.leak_lps == pytest.approx(0.2, rel=0.06)
    assert plant.model.split["P-07-D3"] == 0.3
    assert rec.inflow == pytest.approx(rec.delivered_lps + rec.leak_lps, abs=1e-4)
    plant.close()


def test_demand_sampler_is_reproducible_and_unbiased(net):
    dm = DemandModel(net)
    a = DemandSampler(dm, seed=4).sample(600)
    b = DemandSampler(dm, seed=4).sample(600)
    assert np.array_equal(a, b)
    s = DemandSampler(dm, seed=8)
    mean = np.mean([s.sample(600).sum() for _ in range(600)])
    assert mean == pytest.approx(dm.expected(600).sum(), rel=0.03)


def test_isolation_plans_from_the_valve_graph(net):
    branch = net.isolation_plan("P-07-D3")
    assert branch["close"] == ["V-07-D3"] and branch["lost"] == ["D-07-3"]
    feed = net.isolation_plan("P-07-CB")
    assert feed["close"] == ["V-07-CB"] and sorted(feed["lost"]) == ["D-07-2", "D-07-3"]
    riser = net.isolation_plan("P-RB-07")
    assert riser["close"] == ["V-RB-2", "V-RB-3"] and len(riser["lost"]) == 6
    assert "D-08-3" in riser["lost"]                                 # a protected group
    fed = net.isolation_plan("P-RB-07", backfeed=True)
    assert fed["lost"] == []
    assert set(fed["open"]) == {"V-06-XC", "V-07-XC", "V-08-XC"}
    assert {"V-RB-2", "V-RB-3", "V-06-CB", "V-07-CB", "V-08-CB"} == set(fed["close"])


def test_backfeed_plan_really_isolates_the_leak_and_keeps_service(net, model):
    model.set_demands(DemandModel(net).expected(12 * 60))
    model.set_emitters({"P-RB-07": 0.03})
    assert model.solve().total_leak > 0.1
    plan = net.isolation_plan("P-RB-07", backfeed=True)
    model.set_valves({**{v: "closed" for v in plan["close"]}, **{v: "open" for v in plan["open"]}})
    sol = model.solve()
    assert sol.total_leak == 0.0 and sol.unserved < 1e-6
    idx = [net.node_index[d] for d in net.demand_nodes]
    assert sol.node_p[idx].min() >= net.constraints["min_service_pressure_m"]


def test_a_prv_does_not_pass_flow_backwards(net):
    # L03 is a PRV level: with the feed valve shut and the cross-connection open, the tee is fed
    # through the cross-connection but the feed pipe's leak junction, upstream of the PRV, is not.
    served = net.served_vertices({"V-03-CB": "closed", "V-03-XC": "open"})
    assert "N-03-B" in served and "D-03-2" in served
    assert leak_node("P-03-CB") not in served
    # L07 has no PRV: the same manoeuvre does reach the feed pipe's leak junction
    served = net.served_vertices({"V-07-CB": "closed", "V-07-XC": "open"})
    assert leak_node("P-07-CB") in served
