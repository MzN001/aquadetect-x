"""Anomaly detection. A statistical component, not an agent.

Multivariate EWMA control chart (Lowry et al., 1992) on model-based residuals:

    r_t = telemetry_t - nominal_model(t)                 one channel per telemetry sensor
    w_t = W(t) (r_t - bias(t))                           whitened by time of day
    Z_t = lam * w_t + (1 - lam) * Z_{t-1}
    T2_t = (2 - lam) / lam * |Z_t|^2

One chart per tower. Each watches its own tower's telemetry plus the plant room's shared
channels (main inflow, pump pressure), with its own threshold; the alarm takes whichever chart
is further above its threshold. The towers share one pump, so the other tower's demand swings
move this tower's pressures too: each chart first removes what the other tower's flow meters
explain (a regression-adjusted chart, Hawkins 1991) and whitens what is left. A single chart over
every channel of the block would carry the other tower's channels into the statistic and need a
higher threshold, so a small leak would take longer to show. A building with one tower has one
chart over all its channels.

`bias(t)` and the residual covariance (Ledoit-Wolf shrinkage, one estimate per
hour of day, interpolated between hours) are learned from seeded
normal-operation history of the same building; W(t) is the inverse Cholesky
factor of that covariance. Time-of-day whitening matters: at night the
residuals are sensor noise and nearly uncorrelated, by day they are demand
noise and strongly correlated, and one pooled matrix would blunt the chart.

History is split: the first days fit bias and covariance, the remaining days
are held out to set the threshold. The threshold is the highest T2 level that
normal operation sustained for CONFIRM_TICKS consecutive ticks in the held-out
days, times a margin; an alarm needs that many consecutive ticks above it, so
one noisy tick or an ordinary demand swing does not fire the chart.

After an approved intervention the process is a different one and has no
history: a sensor inside an isolated section is out of service, and the others
respond to demand differently once flow is rerouted. The learned covariance
no longer describes it (applied as is, it reports a healthy isolated building
as out of control). `StateModel` supplies the statistics for such a state from
the hydraulic model instead, and the chart restarts when the state changes.
"""
from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass

import numpy as np
from sklearn.covariance import LedoitWolf

from .. import config
from ..network.model import Network
from ..sim.gateway import ObservationGateway
from ..sim.nominal import TICKS_PER_DAY, NominalModel
from ..sim.plant import Plant

LAMBDA = 0.25
CONFIRM_TICKS = 3          # consecutive ticks above the threshold before an alarm
THRESHOLD_MARGIN = 1.5     # applied to the level normal operation sustained in validation
FIXED_NIGHT_END_H = 5.0    # Baseline A night-flow window is 00:00 to 05:00
METHOD = "MEWMA control chart on model-based residuals (lambda 0.25, time-of-day whitening)"


def telemetry_groups(net: Network) -> list:
    """Each tower's chart as (own channels, conditioning channels): its own telemetry plus the
    shared plant channels, and the other towers' flow meters. The campus tower comes first, since
    its channels come first in the network."""
    towers: dict = {}
    shared = []
    for i, s in enumerate(net.telemetry):
        tower = net.tower_of_zone(s["zone"])
        (towers.setdefault(tower, []) if tower else shared).append(i)
    if len(towers) <= 1:
        return [(np.arange(len(net.telemetry)), np.zeros(0, dtype=int))]
    out = []
    for name, idx in sorted(towers.items(), key=lambda kv: min(kv[1])):
        others = sorted(i for t, ix in towers.items() if t != name for i in ix
                        if net.telemetry[i]["kind"] == "flow")
        out.append((np.array(sorted(shared + idx)), np.array(others, dtype=int)))
    return out


def adjusted_whitener(cov: np.ndarray, own: np.ndarray, cond: np.ndarray) -> np.ndarray:
    """Whitening of the own channels once the conditioning channels are regressed out:
    w = W (r_own - B r_cond), as one matrix acting on r[own then cond]."""
    soo = cov[np.ix_(own, own)]
    if len(cond) == 0:
        return np.linalg.inv(np.linalg.cholesky(soo))
    soc = cov[np.ix_(own, cond)]
    b = np.linalg.solve(cov[np.ix_(cond, cond)], soc.T).T
    w = np.linalg.inv(np.linalg.cholesky(soo - b @ soc.T))
    return np.hstack([w, -w @ b])


def _group_whiteners(whiten: np.ndarray, groups: list) -> list:
    """Each chart's whitening, from the full one: cov = L L' with L = W^-1."""
    covs = [np.linalg.inv(w) @ np.linalg.inv(w).T for w in whiten]
    return [np.stack([adjusted_whitener(c, own, cond) for c in covs]) for own, cond in groups]


@dataclass
class Baseline:
    """What normal operation looks like, learned from history. Arrays are per tick of day."""
    bias: np.ndarray          # [288, n_tel] mean residual
    std: np.ndarray           # [288, n_tel] residual standard deviation
    whiten: np.ndarray        # [288, n_tel, n_tel] W with W r ~ N(0, I)
    threshold: float          # the campus chart's threshold; the other charts are scaled to it
    t2_sorted: np.ndarray     # held-out normal-operation score, sorted (empirical CDF)
    fixed_inflow_max: float   # Baseline A: fixed high-flow limit, L/s
    fixed_night_max: float    # Baseline A: fixed night-flow limit (00:00-05:00), L/s
    fixed_pressure_min: np.ndarray  # Baseline A: fixed low-pressure limit per channel (nan for flows)
    days: int
    ticks: int
    groups: list = None       # each tower's chart: (own channels, conditioning channels)
    gwhiten: list = None      # per chart [288, n_own, n_own + n_cond]
    gthreshold: np.ndarray = None   # each chart's own threshold

    def gidx(self, g: int) -> np.ndarray:
        """Channels chart g reads, own then conditioning, in the order its whitening expects."""
        own, cond = self.groups[g]
        return np.concatenate([own, cond])

    @property
    def gscale(self) -> np.ndarray:
        """Brings each chart's T2 onto the campus chart's scale, so one threshold reads for all."""
        return self.threshold / self.gthreshold

    @staticmethod
    def k(t_min: float) -> int:
        return int(round(t_min / config.TICK_MINUTES)) % TICKS_PER_DAY

    def at(self, t_min: float):
        """(bias, std) at the time of day."""
        k = self.k(t_min)
        return self.bias[k], self.std[k]

    def confidence(self, score: float) -> float:
        """Empirical percentile of a score against held-out normal-operation history."""
        return float(np.searchsorted(self.t2_sorted, score, side="right") / len(self.t2_sorted))


def _cache_key(net: Network) -> str:
    blob = json.dumps(net.raw, sort_keys=True) + json.dumps([
        config.BUILDING_SEED, config.HISTORY_SEED, config.HISTORY_DAYS, config.HISTORY_TRAIN_DAYS,
        config.ROUGHNESS_CV, config.DIAMETER_CV, config.DEMAND_NODE_CV, config.DEMAND_GLOBAL_CV, LAMBDA, CONFIRM_TICKS,
        THRESHOLD_MARGIN, FIXED_NIGHT_END_H, 9])
    return hashlib.sha1(blob.encode()).hexdigest()[:16]


def simulate_normal_history(net: Network, nominal: NominalModel, days: int, seed: int):
    """Run the fault-free plant and return (t_min, observed telemetry, nominal expectation)."""
    plant = Plant(net, demand_seed=seed, keep=8)
    gate = ObservationGateway(plant, noise_seed=seed + 1, keep=8)
    n = days * TICKS_PER_DAY
    ts = np.arange(n) * float(config.TICK_MINUTES)
    obs = np.zeros((n, len(net.telemetry)))
    exp = np.zeros_like(obs)
    tel = np.array(net.telemetry_idx)
    for k, t in enumerate(ts):
        plant.step(float(t))
        obs[k] = gate.observe_tick()
        exp[k] = nominal.expected_channels(float(t))[tel]
    plant.close()
    return ts, obs, exp


def mewma_series(w: np.ndarray, lam: float = LAMBDA) -> np.ndarray:
    """T2 series of whitened residuals w [n, p]."""
    scale = (2.0 - lam) / lam
    acc = np.zeros(w.shape[1])
    out = np.zeros(len(w))
    for k in range(len(w)):
        acc = lam * w[k] + (1.0 - lam) * acc
        out[k] = scale * float(acc @ acc)
    return out


def sustained_level(t2: np.ndarray, run: int) -> float:
    """Highest level exceeded on `run` consecutive ticks."""
    if len(t2) < run:
        return float(t2.max()) if len(t2) else 0.0
    windows = np.lib.stride_tricks.sliding_window_view(t2, run)
    return float(windows.min(axis=1).max())


def _hourly_to_ticks(arr: np.ndarray) -> np.ndarray:
    """Interpolate a per-hour array (bucket centres at hh:30) to the 288 ticks of a day."""
    out = np.zeros((TICKS_PER_DAY,) + arr.shape[1:])
    for k in range(TICKS_PER_DAY):
        h = (k * config.TICK_MINUTES / 60.0 - 0.5) % 24.0
        h0 = int(np.floor(h)) % 24
        f = h - np.floor(h)
        out[k] = arr[h0] * (1.0 - f) + arr[(h0 + 1) % 24] * f
    return out


def whitened(base: Baseline, ts, obs, exp, group: int | None = None) -> np.ndarray:
    """Whitened residuals over every channel, or over one chart's channels."""
    kk = np.array([Baseline.k(float(t)) for t in ts])
    resid = obs - exp - base.bias[kk]
    if group is None:
        return np.einsum("kij,kj->ki", base.whiten[kk], resid)
    return np.einsum("kij,kj->ki", base.gwhiten[group][kk], resid[:, base.gidx(group)])


def chart_series(base: Baseline, ts, obs, exp, thresholds=None) -> np.ndarray:
    """The detector's score over a stretch of history: each chart's T2 on the campus chart's
    scale, and at each tick the highest of them."""
    t2 = [mewma_series(whitened(base, ts, obs, exp, g)) for g in range(len(base.groups))]
    scale = base.gscale if thresholds is None else thresholds[0] / np.asarray(thresholds)
    return np.max(np.stack([s * c for s, c in zip(t2, scale)]), axis=0)


def fit_baseline(net: Network, ts, obs, exp, train_days: int | None = None) -> Baseline:
    """Fit bias and covariance on the first `train_days`; calibrate the threshold on the rest."""
    total_days = int(round(len(ts) * config.TICK_MINUTES / 1440))
    train_days = train_days or max(1, min(config.HISTORY_TRAIN_DAYS, total_days - 1))
    n_train = train_days * TICKS_PER_DAY
    resid = (obs - exp)[:n_train]
    hours = ((ts[:n_train] / 60.0) % 24).astype(int)
    n_tel = resid.shape[1]
    noise_var = np.array([s["noise"]["abs"] for s in net.telemetry]) ** 2
    bias_h = np.zeros((24, n_tel))
    cov_h = np.zeros((24, n_tel, n_tel))
    diag = np.diag_indices(n_tel)
    for h in range(24):
        r = resid[hours == h]
        bias_h[h] = r.mean(axis=0)
        cov_h[h] = LedoitWolf().fit(r - bias_h[h]).covariance_
        cov_h[h][diag] = np.maximum(cov_h[h][diag], noise_var)
    bias = _hourly_to_ticks(bias_h)
    cov = _hourly_to_ticks(cov_h)                      # convex blends of PSD matrices stay PSD
    std = np.sqrt(np.einsum("kii->ki", cov))
    whiten = np.stack([np.linalg.inv(np.linalg.cholesky(c)) for c in cov])

    # Baseline A: the kind of fixed limits a building alarm list carries
    kinds = [s["kind"] for s in net.telemetry]
    main = [i for i, s in enumerate(net.telemetry) if s["id"] == "FT-MAIN"][0]
    night = ((ts / 60.0) % 24) < FIXED_NIGHT_END_H
    fixed_inflow = float(obs[:, main].max() * 1.10)
    fixed_night = float(obs[night, main].max() * 1.50)
    fixed_p = np.array([obs[:, i].min() - 1.0 if kinds[i] == "pressure" else np.nan for i in range(n_tel)])

    groups = telemetry_groups(net)
    base = Baseline(bias, std, whiten, 0.0, np.zeros(1), fixed_inflow, fixed_night, fixed_p,
                    days=total_days, ticks=len(ts), groups=groups, gwhiten=_group_whiteners(whiten, groups))
    held = (ts[n_train:], obs[n_train:], exp[n_train:])
    base.gthreshold = np.array([sustained_level(mewma_series(whitened(base, *held, g)), CONFIRM_TICKS)
                                * THRESHOLD_MARGIN for g in range(len(groups))])
    base.threshold = float(base.gthreshold[0])
    base.t2_sorted = np.sort(chart_series(base, *held))
    return base


def load_baseline(net: Network, nominal: NominalModel) -> Baseline:
    """Learned baseline, cached on disk (it is a property of the building, not of a scenario)."""
    path = config.CACHE_DIR / f"baseline_{_cache_key(net)}.npz"
    if path.exists():
        try:
            d = np.load(path)
            groups = telemetry_groups(net)
            return Baseline(d["bias"], d["std"], d["whiten"], float(d["threshold"]), d["t2_sorted"],
                            float(d["fixed_inflow_max"]), float(d["fixed_night_max"]), d["fixed_pressure_min"],
                            int(d["days"]), int(d["ticks"]), groups=groups,
                            gwhiten=_group_whiteners(d["whiten"], groups), gthreshold=d["gthreshold"])
        except Exception:
            pass
    ts, obs, exp = simulate_normal_history(net, nominal, config.HISTORY_DAYS, config.HISTORY_SEED)
    base = fit_baseline(net, ts, obs, exp)
    try:
        config.CACHE_DIR.mkdir(parents=True, exist_ok=True)
        np.savez(path, bias=base.bias, std=base.std, whiten=base.whiten, threshold=base.threshold,
                 gthreshold=base.gthreshold, t2_sorted=base.t2_sorted, fixed_inflow_max=base.fixed_inflow_max,
                 fixed_night_max=base.fixed_night_max, fixed_pressure_min=base.fixed_pressure_min,
                 days=base.days, ticks=base.ticks)
    except OSError:                  # read-only install: keep the fitted baseline in memory
        pass
    return base


class StateModel:
    """Residual statistics of the telemetry in a valve/pump state that has no history.

    Covariance of one tick's residuals, derived from the model of that state:

        S(t) = J D J' + s_g^2 (J d)(J d)' + R

    J is the sensitivity of the telemetry channels to each fixture group's demand in
    this state (finite differences on the no-fault model), D the per-group demand
    variance, s_g the building-wide demand variation, d the expected demand and R the
    instrument noise. These are the demand-uncertainty assumptions the inference
    engine already uses. One estimate per hour of day, interpolated between hours
    like the learned baseline, computed on first use (one EPANET solve per fixture group, plus one, per hour).

    Channels whose sensor has no hydraulic connection to the supply in this state are
    out of service and left out of the statistic.
    """

    def __init__(self, net: Network, nominal: NominalModel, valve_state: dict, pump_speed: float):
        self.net = net
        self.nominal = nominal
        self.valve_state = dict(valve_state)
        self.pump_speed = float(pump_speed)
        self._tel = np.array(net.telemetry_idx)
        self._noise_abs = np.array([s["noise"]["abs"] for s in net.telemetry])
        self._noise_rel = np.array([s["noise"]["rel"] for s in net.telemetry])
        self.in_service = self._in_service()
        # each tower's chart keeps the channels of its group that are still in service
        self.group_live = [(own[self.in_service[own]], cond[self.in_service[cond]])
                           for own, cond in telemetry_groups(net)]
        self._hours: dict = {}
        self._ticks: dict = {}
        self.solves = 0

    def _in_service(self) -> np.ndarray:
        net = self.net
        served = net.served_vertices(self.valve_state)
        live = []
        for s in net.telemetry:
            target = s["target"]["id"]
            pipe = net.pipe_by_id.get(target)
            live.append((pipe["from"] in served and pipe["to"] in served) if pipe is not None else target in served)
        return np.array(live, dtype=bool)

    @property
    def out_of_service(self) -> list:
        return [s["id"] for s, ok in zip(self.net.telemetry, self.in_service) if not ok]

    def _solve(self, t_min: float, demand: np.ndarray) -> np.ndarray:
        self.solves += 1
        return self.nominal.solve(t_min, self.valve_state, self.pump_speed, demand=demand).channels[self._tel]

    def _hour(self, hour: int) -> np.ndarray:
        cov = self._hours.get(hour)
        if cov is None:
            t = hour * 60.0 + 30.0                               # bucket centre, as in the learned baseline
            d = self.nominal.dm.expected(t)
            mu = self._solve(t, d)
            jac = np.zeros((len(mu), len(d)))
            for i in range(len(d)):
                step = max(0.5 * d[i], 0.004)
                dd = d.copy()
                dd[i] += step
                jac[:, i] = (self._solve(t, dd) - mu) / step
            common = jac @ d
            cov = ((jac * (config.DEMAND_NODE_CV * d) ** 2) @ jac.T
                   + config.DEMAND_GLOBAL_CV ** 2 * np.outer(common, common)
                   + np.diag((self._noise_abs + self._noise_rel * np.abs(mu)) ** 2))
            self._hours[hour] = cov
        return cov

    def at(self, t_min: float):
        """(std of every channel, whitening matrix of each chart's channels in service) at the time
        of day."""
        k = Baseline.k(t_min)
        hit = self._ticks.get(k)
        if hit is None:
            h = (k * config.TICK_MINUTES / 60.0 - 0.5) % 24.0
            h0 = int(np.floor(h)) % 24
            f = h - np.floor(h)
            cov = self._hour(h0) * (1.0 - f) + self._hour((h0 + 1) % 24) * f
            whitens = [adjusted_whitener(cov, own, cond) for own, cond in self.group_live]
            hit = self._ticks[k] = (np.sqrt(np.diag(cov)), whitens)
        return hit


@dataclass
class DetectorState:
    score: float
    threshold: float
    alarm: bool
    exceed_run: int
    z: np.ndarray            # per-channel standardised residual of this tick (0 for a channel out of service)
    residual: np.ndarray     # bias-corrected residual of this tick
    std: np.ndarray = None   # per-channel standard deviation the chart used for this tick
    in_service: np.ndarray = None   # None when every channel is in service


class MewmaDetector:
    def __init__(self, baseline: Baseline, lam: float = LAMBDA, confirm: int = CONFIRM_TICKS):
        self.base = baseline
        self.lam = lam
        self.confirm = confirm
        self.state: StateModel | None = None
        self.reset()

    def reset(self):
        self._acc = None
        self._run = 0
        self.last: DetectorState | None = None

    def set_state(self, state: StateModel | None):
        """Use the statistics of a new valve/pump state (None = normal settings, the learned
        baseline) and restart the chart: what it accumulated belongs to the previous process."""
        self.state = state
        self.reset()

    def std_at(self, t_min: float) -> np.ndarray:
        """Per-channel residual standard deviation the chart applies at this time of day."""
        if self.state is None:
            return self.base.std[self.base.k(t_min)]
        return self.state.at(t_min)[0]

    def update(self, t_min: float, observed: np.ndarray, expected: np.ndarray) -> DetectorState:
        k = self.base.k(t_min)
        resid = observed - expected - self.base.bias[k]
        if self.state is None:
            std, live = self.base.std[k], None
            ws = [gw[k] @ resid[self.base.gidx(g)] for g, gw in enumerate(self.base.gwhiten)]
            z = resid / std
        else:
            std, whitens = self.state.at(t_min)
            live = self.state.in_service
            ws = [w @ resid[np.concatenate([own, cond])] for w, (own, cond) in zip(whitens, self.state.group_live)]
            z = np.where(live, resid / std, 0.0)
        if self._acc is None or [len(a) for a in self._acc] != [len(w) for w in ws]:
            self._acc = [np.zeros(len(w)) for w in ws]
        self._acc = [self.lam * w + (1.0 - self.lam) * a for w, a in zip(ws, self._acc)]
        # every tower's chart on the campus chart's scale; the one furthest above its threshold counts
        c = (2.0 - self.lam) / self.lam
        score = max(c * float(a @ a) * s for a, s in zip(self._acc, self.base.gscale))
        self._run = self._run + 1 if score > self.base.threshold else 0
        self.last = DetectorState(score, self.base.threshold, self._run >= self.confirm, self._run,
                                  z, resid, std, live)
        return self.last


class FixedThresholdDetector:
    """Baseline A: fixed alarm limits, no model. A high-flow limit by day, a
    night-flow limit between 00:00 and 05:00, and low-pressure limits."""

    def __init__(self, net: Network, baseline: Baseline, confirm: int = CONFIRM_TICKS):
        self.base = baseline
        self.confirm = confirm
        self.net = net
        self._main = [i for i, s in enumerate(net.telemetry) if s["id"] == "FT-MAIN"][0]
        self._p = [i for i, s in enumerate(net.telemetry) if s["kind"] == "pressure"]
        self._run = 0
        self.tripped: list = []
        self.last_obs: np.ndarray | None = None

    def reset(self):
        self._run = 0
        self.tripped = []

    def update(self, t_min: float, observed: np.ndarray) -> bool:
        self.last_obs = observed
        trips = []
        hour = (t_min / 60.0) % 24.0
        limit = self.base.fixed_night_max if hour < FIXED_NIGHT_END_H else self.base.fixed_inflow_max
        if observed[self._main] > limit:
            trips.append(("FT-MAIN", float(observed[self._main]), float(limit)))
        for i in self._p:
            if observed[i] < self.base.fixed_pressure_min[i]:
                trips.append((self.net.telemetry[i]["id"], float(observed[i]),
                              float(self.base.fixed_pressure_min[i])))
        self._run = self._run + 1 if trips else 0
        if trips:
            self.tripped = trips
        return self._run >= self.confirm
