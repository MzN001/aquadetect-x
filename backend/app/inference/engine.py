"""Numerical engine behind the Leak Investigation Agent.

The agent decides *which* hypotheses to simulate and *which* measurement to
request. Everything quantitative is computed here.

Hypotheses
    leak on pipe p     emitter at LK~p, eight magnitudes from 0.03 to 0.6 L/s
    demand surge at n  extra metered demand at group n, same magnitudes
  Each (element, grid magnitude) is one EPANET solve at the window-mean expected
  demand and predicts all 150 measurement channels. Between the solved
  magnitudes the predictions are densified with monotone cubic (PCHIP)
  interpolation and then treated as piecewise linear, so within each short
  interval the fit is a quadratic in the interpolation parameter t and both
  its optimum and its integral over t have closed forms. Magnitude is therefore
  continuous, not snapped to a grid.

Likelihood
    y_O ~ N(mu_h[O], S[O, O])
  S combines, for window-averaged readings,
    * demand uncertainty propagated to first order through the model
      (S_d = J D J' + s_g^2 (J d)(J d)', J = d channels / d demand by finite
      differences; checked against Monte-Carlo sampling in the tests),
    * instrument noise (a fixed part plus a part proportional to the reading), and
    * a model-error term on pressures and loop flows: a floor for as-built
      tolerance plus a few percent of the observed change, because the flow
      split around the riser loop is sensitive to the laminar-turbulent
      transition at low night flows.

Posterior
    P(element | y) is proportional to prior(element) * integral over magnitude of
    the likelihood, normalised over the hypotheses simulated so far.
    Priors: 0.75 of the mass on leaks, shared in proportion to pipe length;
    0.25 on demand surges, shared equally; magnitude log-uniform over the grid.

Expected information gain of an unread point c
    I(E; Y_c | y_O) = H(Y_c | y_O) - H(Y_c | E, y_O)
  The predictive distribution of Y_c under each hypothesis is Gaussian with the
  same conditional variance, so this is the mutual information of a Gaussian
  mixture grouped by element, integrated by 1-D quadrature.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from scipy.interpolate import PchipInterpolator
from scipy.special import log_ndtr, logsumexp
from scipy.stats import chi2

from .. import config
from ..detect.mewma import Baseline
from ..network.model import Network
from ..sim.epanet import HydraulicModel
from ..sim.gateway import EvidenceWindow
from ..sim.nominal import NominalModel

MAGNITUDE_GRID = np.round(np.geomspace(0.03, 0.60, 8), 4)          # L/s, solved by EPANET
DENSIFY = 3                        # PCHIP sub-intervals per solved interval
MODEL_ERROR_CHANGE_LOOP = 0.04     # loop flows: share of the observed change
MODEL_ERROR_CHANGE_PRESSURE = 0.02  # pressures: share of the observed change
LEAK_PRIOR_MASS = 0.75
SURGE_PRIOR_MASS = 0.25
MODEL_ERROR_LOOP_REL = 0.012       # loop-flow calibration uncertainty (as-built bore tolerance)
MODEL_ERROR_LOOP_ABS = 0.0005      # L/s
MODEL_ERROR_PRESSURE = 0.01        # m
FIT_P_VALUE = 1e-3                 # below this, no simulated hypothesis explains the data
NODES = np.array([-1.0, 0.0, 1.0])            # magnitude quadrature nodes, in posterior sd
NODE_W = np.array([0.25, 0.5, 0.25])
EIG_MAX_COMPONENTS = 140
EIG_GRID_STEP = 0.3                # quadrature step in units of the predictive sigma
EIG_MAX_POINTS = 2400


def hyp_id(kind: str, element_id: str) -> str:
    return f"{'leak' if kind == 'leak' else 'surge'}:{element_id}"


def _log_diff_ndtr(u1: np.ndarray, u2: np.ndarray) -> np.ndarray:
    """log(Phi(u2) - Phi(u1)) for u2 >= u1, stable in both tails."""
    flip = u1 > 0
    lo = np.where(flip, -u2, u1)
    hi = np.where(flip, -u1, u2)
    la, lb = log_ndtr(hi), log_ndtr(lo)
    with np.errstate(divide="ignore", invalid="ignore"):
        out = la + np.log1p(-np.exp(np.minimum(lb - la, 0.0)))
    return np.where(np.isfinite(out), out, -745.0)


@dataclass
class Candidate:
    kind: str                      # "leak" | "demand_surge"
    element_id: str
    prior: float
    q: np.ndarray                  # magnitude at each solved grid point, L/s
    pred: np.ndarray               # [G, n_channels] predicted channel means
    dq: np.ndarray = None          # densified magnitudes
    dpred: np.ndarray = None       # [G', n_channels] densified predictions

    @property
    def id(self) -> str:
        return hyp_id(self.kind, self.element_id)

    def densify(self):
        """Fill in between the solved magnitudes with monotone cubic interpolation."""
        t = np.linspace(0.0, 1.0, DENSIFY + 1)[:-1]
        if np.all(np.diff(self.q) > 1e-9):
            dq = np.concatenate([self.q[k] + t * (self.q[k + 1] - self.q[k]) for k in range(len(self.q) - 1)]
                                + [self.q[-1:]])
            self.dq, self.dpred = dq, PchipInterpolator(self.q, self.pred, axis=0)(dq)
        else:
            # magnitudes not increasing (a leak on a section with no supply): nothing to interpolate
            idx = np.linspace(0, len(self.q) - 1, (len(self.q) - 1) * DENSIFY + 1)
            lo = np.floor(idx).astype(int).clip(0, len(self.q) - 2)
            w = (idx - lo)[:, None]
            self.dq = self.q[lo] + (idx - lo) * (self.q[lo + 1] - self.q[lo])
            self.dpred = self.pred[lo] * (1 - w) + self.pred[lo + 1] * w


class InferenceEngine:
    def __init__(self, net: Network, nominal: NominalModel, sim: HydraulicModel, baseline: Baseline,
                 window: EvidenceWindow):
        self.net = net
        self.nominal = nominal
        self.sim = sim
        self.window = window
        self.K = window.ticks
        self.t_end = window.end_min
        self.valve_state = dict(window.valve_state)
        self.pump_speed = window.pump_speed
        self.n_ch = len(net.sensors)
        self.tel_idx = np.array(net.telemetry_idx)
        self.simulations = 0

        self.d_mean = nominal.dm.window_mean(self.t_end, self.K)
        self._prepare_model()
        s0 = self._solve()
        self.mu0 = s0.channels.copy()
        self.leak_p0 = {pid: max(self.sim.leak_node_pressure(pid), 1.0) for pid in net.leak_pipes}
        self.sigma = self._covariance()
        self.sd = np.sqrt(np.diag(self.sigma))

        # observations: telemetry window mean, corrected by the learned time-of-day bias
        ticks = [self.t_end - k * config.TICK_MINUTES for k in range(self.K)]
        bias = np.mean([baseline.bias[baseline.k(t)] for t in ticks], axis=0)
        self.observed: dict = {}
        self.raw_observed: dict = {}
        for j, ci in enumerate(self.tel_idx):
            self.observed[int(ci)] = float(window.telemetry_mean[j] - bias[j])
            self.raw_observed[int(ci)] = float(window.telemetry_mean[j])
            self._set_reading_noise(int(ci), float(window.telemetry_mean[j]))

        total_len = sum(net.pipe_by_id[p]["length"] for p in net.leak_pipes)
        self._leak_prior = {p: LEAK_PRIOR_MASS * net.pipe_by_id[p]["length"] / total_len for p in net.leak_pipes}
        self._surge_prior = {n: SURGE_PRIOR_MASS / len(net.demand_nodes) for n in net.demand_nodes}
        self.candidates: dict = {}
        self._post_cache = None

    # ------------------------------------------------------------ hydraulics
    def _prepare_model(self):
        m = self.sim
        m.set_valves(self.valve_state, full=True)
        m.set_pump_speed(self.pump_speed)
        m.set_emitters(None)
        m.set_demands(self.d_mean)

    def _solve(self, channels_only: bool = False):
        self.simulations += 1
        return self.sim.solve(channels_only=channels_only)

    def _covariance(self) -> np.ndarray:
        """Covariance of window-averaged readings of every channel under normal operation."""
        net, m = self.net, self.sim
        n_d = len(net.demand_nodes)
        jac = np.zeros((self.n_ch, n_d))
        with m.lock:
            self._prepare_model()
            for i in range(n_d):
                step = max(0.5 * self.d_mean[i], 0.004)
                d = self.d_mean.copy()
                d[i] += step
                m.set_demands(d)
                jac[:, i] = (self._solve(channels_only=True).channels - self.mu0) / step
            m.set_demands(self.d_mean)
        self.jacobian = jac
        var_node = (config.DEMAND_NODE_CV ** 2 / self.K) * self.d_mean ** 2
        var_glob = config.DEMAND_GLOBAL_CV ** 2 / self.K
        common = jac @ self.d_mean
        cov = (jac * var_node) @ jac.T + var_glob * np.outer(common, common)
        model = np.zeros(self.n_ch)
        for i, s in enumerate(net.sensors):
            if s["kind"] == "pressure":
                model[i] = MODEL_ERROR_PRESSURE ** 2
            elif s["class"] in ("riser_clamp", "telemetry_flow"):
                model[i] = (MODEL_ERROR_LOOP_REL * abs(self.mu0[i]) + MODEL_ERROR_LOOP_ABS) ** 2
        self._noise_abs = np.array([s["noise"]["abs"] for s in net.sensors])
        self._noise_rel = np.array([s["noise"]["rel"] for s in net.sensors])
        self._noise_div = np.array([self.K if s["mode"] == "telemetry" else 1.0 for s in net.sensors])
        self._change_rel = np.array([
            MODEL_ERROR_CHANGE_PRESSURE if s["kind"] == "pressure" else
            MODEL_ERROR_CHANGE_LOOP if (s["class"] == "riser_clamp"
                                        or (s["class"] == "telemetry_flow" and s["id"] != "FT-MAIN")) else 0.0
            for s in net.sensors])
        self.demand_var = np.diag(cov).copy()                 # demand-induced variance of each channel
        self._base_var = self.demand_var + model              # demand + model error, without the instrument
        return cov + np.diag(model + self._instrument_var(np.arange(self.n_ch), self.mu0))

    def _instrument_var(self, idx, value) -> np.ndarray:
        """Instrument variance of a reading of the given size (noise has a part proportional to the reading)."""
        return (self._noise_abs[idx] + self._noise_rel[idx] * np.abs(value)) ** 2 / self._noise_div[idx]

    def _change_var(self, idx, change) -> np.ndarray:
        """Model-error variance that grows with how far a channel has moved from its no-fault value."""
        return (self._change_rel[idx] * np.abs(change)) ** 2

    def _set_reading_noise(self, ci: int, value: float):
        """Once a channel is read, evaluate its noise at the value actually read."""
        self.sigma[ci, ci] = (self._base_var[ci] + float(self._instrument_var(ci, value))
                              + float(self._change_var(ci, value - self.mu0[ci])))
        self.sd[ci] = float(np.sqrt(self.sigma[ci, ci]))

    # ------------------------------------------------------------ hypotheses
    def untested(self) -> dict:
        return {
            "leak": [p for p in self.net.leak_pipes if hyp_id("leak", p) not in self.candidates],
            "demand_surge": [n for n in self.net.demand_nodes if hyp_id("demand_surge", n) not in self.candidates],
        }

    def coverage(self) -> float:
        """Prior mass of the hypotheses simulated so far."""
        return float(sum(c.prior for c in self.candidates.values()))

    def simulate(self, pipes: list | None = None, nodes: list | None = None) -> dict:
        """Run the hydraulic model for leak candidates on `pipes` and surge candidates at `nodes`."""
        net, m = self.net, self.sim
        added = []
        G = len(MAGNITUDE_GRID)
        with m.lock:
            self._prepare_model()
            for pid in pipes or []:
                if pid not in self._leak_prior or hyp_id("leak", pid) in self.candidates:
                    continue
                q = np.zeros(G)
                pred = np.zeros((G, self.n_ch))
                for k, target in enumerate(MAGNITUDE_GRID):
                    m.set_emitters({pid: target / np.sqrt(self.leak_p0[pid])})
                    s = self._solve(channels_only=True)
                    q[k] = s.total_leak
                    pred[k] = s.channels
                m.set_emitters(None)
                c = Candidate("leak", pid, self._leak_prior[pid], q, pred)
                c.densify()
                self.candidates[c.id] = c
                added.append(c.id)
            for nid in nodes or []:
                if nid not in self._surge_prior or hyp_id("demand_surge", nid) in self.candidates:
                    continue
                i = net.demand_index[nid]
                pred = np.zeros((G, self.n_ch))
                for k, target in enumerate(MAGNITUDE_GRID):
                    d = self.d_mean.copy()
                    d[i] += target
                    m.set_demands(d)
                    pred[k] = self._solve(channels_only=True).channels
                m.set_demands(self.d_mean)
                c = Candidate("demand_surge", nid, self._surge_prior[nid], MAGNITUDE_GRID.copy(), pred)
                c.densify()
                self.candidates[c.id] = c
                added.append(c.id)
        self._post_cache = None
        return {"added": added, "total": len(self.candidates)}

    # -------------------------------------------------------------- posterior
    def add_observation(self, channel: int, value: float):
        self.observed[int(channel)] = float(value)
        self.raw_observed[int(channel)] = float(value)
        self._set_reading_noise(int(channel), float(value))
        self._post_cache = None

    def posterior(self) -> dict:
        """Posterior over simulated elements given every observation so far."""
        if self._post_cache is not None:
            return self._post_cache
        if not self.candidates:
            self._post_cache = {"ids": [], "p": np.zeros(0), "entropy": 0.0, "explained": False, "dof": 1}
            return self._post_cache
        ids = list(self.candidates)
        cands = [self.candidates[i] for i in ids]
        Q = np.stack([c.dq for c in cands])                      # [E, G']
        P = np.stack([c.dpred for c in cands])                   # [E, G', n_ch]
        prior = np.array([c.prior for c in cands])
        E, G, _ = P.shape
        S = G - 1
        obs_idx = np.array(sorted(self.observed))
        y = np.array([self.observed[i] for i in obs_idx])
        chol = np.linalg.cholesky(self.sigma[np.ix_(obs_idx, obs_idx)])
        yw = np.linalg.solve(chol, y)
        Pw = np.linalg.solve(chol, P[:, :, obs_idx].reshape(E * G, -1).T).T.reshape(E, G, -1)
        r0 = yw[None, None, :] - Pw[:, :-1, :]                   # residual at the start of each interval
        d = Pw[:, 1:, :] - Pw[:, :-1, :]                         # change of the prediction across it
        a = np.einsum("esn,esn->es", d, d)
        b = np.einsum("esn,esn->es", d, r0)
        c = np.einsum("esn,esn->es", r0, r0)
        a_safe = np.maximum(a, 1e-12)
        t_hat = b / a_safe
        t_star = np.clip(t_hat, 0.0, 1.0)
        chi_seg = np.maximum(c - 2.0 * b * t_star + a * t_star ** 2, 0.0)
        root = np.sqrt(a_safe)
        log_int = (-0.5 * (c - b * b / a_safe) + 0.5 * np.log(2.0 * np.pi) - np.log(root)
                   + _log_diff_ndtr((0.0 - t_hat) * root, (1.0 - t_hat) * root))
        log_int = np.where(a < 1e-9, -0.5 * c, log_int)          # flat interval: the integrand is constant
        log_ev = logsumexp(log_int, axis=1) - np.log(S)
        logw = np.log(prior) + log_ev
        p_el = np.exp(logw - logsumexp(logw))
        seg_w = np.exp(log_int - logsumexp(log_int, axis=1, keepdims=True))      # [E, S]

        best_s = np.argmin(chi_seg, axis=1)
        rows = np.arange(E)
        tb = t_star[rows, best_s]
        best_q = Q[rows, best_s] + tb * (Q[rows, best_s + 1] - Q[rows, best_s])
        best_pred = P[rows, best_s] + tb[:, None] * (P[rows, best_s + 1] - P[rows, best_s])
        best_chi = chi_seg[rows, best_s]
        sd_o = self.sd[obs_idx]
        rms = np.sqrt(np.mean(((y[None, :] - best_pred[:, obs_idx]) / sd_o[None, :]) ** 2, axis=1))

        # mixture components for predictive distributions: three magnitude nodes per interval
        t_nodes = np.clip(t_hat[:, :, None] + NODES[None, None, :] / root[:, :, None], 0.0, 1.0)   # [E, S, 3]
        comp_pred = (P[:, :-1, None, :] + t_nodes[..., None] * (P[:, 1:, None, :] - P[:, :-1, None, :]))
        comp_w = p_el[:, None, None] * seg_w[:, :, None] * NODE_W[None, None, :]
        owner = np.broadcast_to(rows[:, None, None], comp_w.shape)

        nz = p_el[p_el > 0]
        dof = max(len(obs_idx) - 1, 1)
        self._post_cache = {
            "ids": ids, "p": p_el, "entropy": float(-(nz * np.log2(nz)).sum()),
            "best_q": best_q, "chi2": best_chi, "rms_z": rms, "dof": dof, "best_pred": best_pred,
            "w": comp_w.reshape(-1), "owner": owner.reshape(-1), "pred": comp_pred.reshape(-1, self.n_ch),
            "obs_idx": obs_idx, "y": y, "chol": chol,
            "explained": bool(best_chi.min() <= chi2.ppf(1.0 - FIT_P_VALUE, dof)),
        }
        return self._post_cache

    def ranking(self, top_n: int = 8) -> list:
        post = self.posterior()
        if not post["ids"]:
            return []
        out = []
        for gi in np.argsort(-post["p"], kind="stable")[:top_n]:
            c = self.candidates[post["ids"][gi]]
            out.append(self._hypothesis_dict(c, float(post["p"][gi]), float(post["best_q"][gi]),
                                             float(post["chi2"][gi]), int(post["dof"]), float(post["rms_z"][gi])))
        return out

    def _hypothesis_dict(self, c: Candidate, p: float, q: float, chi: float, dof: int, rms: float) -> dict:
        net = self.net
        if c.kind == "leak":
            el = net.pipe_by_id[c.element_id]
            label = f"Leak on {el['label']}"
        else:
            el = net.node_by_id[c.element_id]
            label = f"Demand surge at {el['label']}"
        return {"id": c.id, "kind": c.kind, "element_id": c.element_id, "label": label, "zone": el["zone"],
                "level": el["level"], "probability": round(p, 5), "best_magnitude_lps": round(q, 4),
                "fit": {"chi2": round(chi, 3), "dof": dof, "rms_z": round(rms, 3)}}

    def zone_ranking(self, top_n: int = 6) -> list:
        post = self.posterior()
        zones: dict = {}
        for hid, p in zip(post["ids"], post["p"]):
            c = self.candidates[hid]
            el = self.net.pipe_by_id[c.element_id] if c.kind == "leak" else self.net.node_by_id[c.element_id]
            zones[el["zone"]] = zones.get(el["zone"], 0.0) + float(p)
        return [{"zone": z, "probability": round(p, 5)}
                for z, p in sorted(zones.items(), key=lambda kv: (-kv[1], kv[0]))[:top_n]]

    def classification(self) -> tuple:
        """("leak" | "demand_surge" | "undetermined", probability of that class)."""
        post = self.posterior()
        if not post["ids"]:
            return "undetermined", 0.0
        p_leak = float(sum(p for hid, p in zip(post["ids"], post["p"]) if self.candidates[hid].kind == "leak"))
        if p_leak >= 0.5:
            return "leak", p_leak
        return "demand_surge", 1.0 - p_leak

    def entropy(self) -> float:
        return self.posterior()["entropy"]

    def top(self) -> dict | None:
        r = self.ranking(1)
        return r[0] if r else None

    # ---------------------------------------------------- information gain
    def information_gain(self, exclude: set | None = None) -> list:
        """Expected information gain (bits) of every unread on-demand point."""
        net = self.net
        post = self.posterior()
        exclude = exclude or set()
        cand = [i for i in net.on_demand_idx if i not in self.observed and net.sensors[i]["id"] not in exclude]
        if not post["ids"] or not cand:
            return []
        w, owner, pred = post["w"], post["owner"], post["pred"]
        keep = np.argsort(-w, kind="stable")[:EIG_MAX_COMPONENTS]
        keep = keep[w[keep] > 1e-9 * w.max()]
        wk = w[keep] / w[keep].sum()
        _groups, g_idx = np.unique(owner[keep], return_inverse=True)
        p_g = np.bincount(g_idx, weights=wk)
        h_now = float(-(p_g[p_g > 0] * np.log2(p_g[p_g > 0])).sum())
        obs_idx, y, chol = post["obs_idx"], post["y"], post["chol"]
        c_idx = np.array(cand)
        s_co = self.sigma[np.ix_(c_idx, obs_idx)]
        gain = np.linalg.solve(chol.T, np.linalg.solve(chol, s_co.T)).T        # S_co S_oo^-1
        cond_var = self.sigma[c_idx, c_idx] - np.einsum("ij,ij->i", gain, s_co)
        pk = pred[keep]
        resid = y[None, :] - pk[:, obs_idx]
        means = pk[:, c_idx] + resid @ gain.T                                   # [n_comp, n_cand]
        # instrument noise at the size of reading the hypotheses expect, not at the no-fault value
        typical = wk @ np.abs(pk[:, c_idx])
        change = wk @ np.abs(pk[:, c_idx] - self.mu0[c_idx][None, :])
        cond_var = np.maximum(cond_var + self._instrument_var(c_idx, typical)
                              - self._instrument_var(c_idx, self.mu0[c_idx])
                              + self._change_var(c_idx, change), 1e-12)
        out = []
        for j, ci in enumerate(c_idx):
            sd = float(np.sqrt(cond_var[j]))
            bits = self._mixture_information(means[:, j] / sd, wk, g_idx, p_g) if h_now > 1e-9 else 0.0
            s = net.sensors[ci]
            bits = min(bits, h_now)
            out.append({"sensor_id": s["id"], "label": s["label"], "kind": s["kind"], "class": s["class"],
                        "level": s["level"], "zone": s["zone"], "cost_min": float(s["cost_min"]),
                        "eig_bits": round(bits, 4),
                        "bits_per_min": round(bits / max(float(s["cost_min"]), 1e-9), 5),
                        "predictive_sd": round(sd, 5)})
        out.sort(key=lambda r: (-r["bits_per_min"], r["sensor_id"]))
        return out

    @staticmethod
    def _mixture_information(a: np.ndarray, w: np.ndarray, g_idx: np.ndarray, p_g: np.ndarray) -> float:
        """I(G; U) in bits for U | component j ~ N(a_j, 1), components weighted w, grouped by g_idx."""
        if a.max() - a.min() < 0.05:
            return 0.0
        lo, hi = a.min() - 5.0, a.max() + 5.0
        n = int(min(EIG_MAX_POINTS, max(200, (hi - lo) / EIG_GRID_STEP)))
        if (hi - lo) / n > 0.6:
            # components far apart: integrate only where there is mass
            pts = (a[:, None] + np.linspace(-5.0, 5.0, 34)[None, :]).ravel()
            u = np.unique(np.round(pts / EIG_GRID_STEP) * EIG_GRID_STEP)
            if len(u) > EIG_MAX_POINTS:
                u = np.linspace(lo, hi, EIG_MAX_POINTS)
        else:
            u = np.linspace(lo, hi, n)
        dens = np.exp(-0.5 * (u[None, :] - a[:, None]) ** 2) / np.sqrt(2.0 * np.pi)
        joint = np.zeros((len(p_g), len(u)))
        np.add.at(joint, g_idx, w[:, None] * dens)                             # f_g(u) = P(g) p(u | g)
        marg = joint.sum(axis=0)
        with np.errstate(divide="ignore", invalid="ignore"):
            ratio = joint / (p_g[:, None] * marg[None, :])
            integrand = np.where(joint > 1e-300, joint * np.log2(ratio), 0.0).sum(axis=0)
        return float(max(0.0, np.sum(integrand * np.gradient(u))))

    def indistinguishable(self, a_id: str, b_id: str, points: list) -> bool:
        """True when no listed unread point separates two hypotheses by more than about one
        predictive standard deviation."""
        post = self.posterior()
        ids = post["ids"]
        if a_id not in ids or b_id not in ids:
            return False
        pa, pb = post["best_pred"][ids.index(a_id)], post["best_pred"][ids.index(b_id)]
        for sid in points:
            ci = self.net.sensor_index[sid]
            if abs(pa[ci] - pb[ci]) / self.sd[ci] > 1.0:
                return False
        return True

    # --------------------------------------------------------------- reports
    def reading_table(self) -> list:
        """Observed vs expected for everything read so far."""
        rows = []
        for ci in sorted(self.observed):
            s = self.net.sensors[ci]
            exp = float(self.mu0[ci])
            val = float(self.observed[ci])
            rows.append({"sensor_id": s["id"], "label": s["label"], "unit": s["unit"], "mode": s["mode"],
                         "observed": round(val, 4), "expected": round(exp, 4),
                         "residual": round(val - exp, 4), "z": round((val - exp) / self.sd[ci], 2)})
        return rows

    def compare(self, ids: list, max_rows: int = 8) -> dict:
        """Per-sensor predicted vs observed for chosen hypotheses, most discriminating first."""
        post = self.posterior()
        ids = [i for i in ids if i in post["ids"]]
        if not ids:
            return {"hypotheses": [], "sensors": []}
        preds_all = [post["best_pred"][post["ids"].index(i)] for i in ids]
        table = []
        for ci in post["obs_idx"]:
            s = self.net.sensors[ci]
            preds = [float(p[ci]) for p in preds_all]
            obs = float(self.observed[int(ci)])
            zs = [(obs - p) / self.sd[ci] for p in preds]
            spread = (max(preds) - min(preds)) / self.sd[ci]
            table.append({"sensor_id": s["id"], "unit": s["unit"], "observed": round(obs, 4),
                          "expected_no_fault": round(float(self.mu0[ci]), 4),
                          "predicted": {i: round(p, 4) for i, p in zip(ids, preds)},
                          "z": {i: round(z, 2) for i, z in zip(ids, zs)},
                          "separation_sigma": round(float(spread), 2)})
        table.sort(key=lambda r: -r["separation_sigma"])
        summary = []
        for i in ids:
            gi = post["ids"].index(i)
            summary.append({"id": i, "probability": round(float(post["p"][gi]), 5),
                            "best_magnitude_lps": round(float(post["best_q"][gi]), 4),
                            "chi2": round(float(post["chi2"][gi]), 2), "dof": int(post["dof"])})
        return {"hypotheses": summary, "sensors": table[:max_rows]}

    def prediction(self, hid: str, channel: int) -> float | None:
        post = self.posterior()
        if hid not in post["ids"]:
            return None
        return float(post["best_pred"][post["ids"].index(hid), channel])

    def best_fit_fault(self) -> dict | None:
        """The top hypothesis in a form the hydraulic model can apply."""
        top = self.top()
        if top is None:
            return None
        if top["kind"] == "leak":
            pid = top["element_id"]
            return {"kind": "leak", "element_id": pid, "magnitude_lps": top["best_magnitude_lps"],
                    "emitter": self.emitter_for(pid, top["best_magnitude_lps"])}
        return {"kind": "demand_surge", "element_id": top["element_id"],
                "magnitude_lps": top["best_magnitude_lps"]}

    def emitter_for(self, pipe_id: str, magnitude_lps: float) -> float:
        """Emitter coefficient giving `magnitude_lps` at the leak-node pressure the fitted leak leaves.

        The no-fault pressure would overstate it: a leak lowers the pressure at its own node."""
        c = self.candidates.get(hyp_id("leak", pipe_id))
        if c is None:
            return float(magnitude_lps / np.sqrt(self.leak_p0[pipe_id]))
        coeff = MAGNITUDE_GRID / np.sqrt(self.leak_p0[pipe_id])      # coefficients that produced c.q
        return float(np.interp(magnitude_lps, c.q, coeff))
