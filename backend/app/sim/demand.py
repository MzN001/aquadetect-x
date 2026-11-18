"""Water demand: expected diurnal patterns and the plant's stochastic draw."""
from __future__ import annotations

import math

import numpy as np

from .. import config
from ..network.model import Network


class DemandModel:
    """Expected demand per fixture group: base x hourly pattern (linear interpolation)."""

    def __init__(self, net: Network):
        self.net = net
        self.base = np.array([net.node_by_id[d]["demand"]["base_lps"] for d in net.demand_nodes], float)
        self.categories = [net.node_by_id[d]["demand"]["category"] for d in net.demand_nodes]
        self.patterns = {k: np.asarray(v, float) for k, v in net.raw["demand_patterns"].items()}
        cats = sorted(self.patterns)
        self._cat_idx = np.array([cats.index(c) for c in self.categories])
        self._table = np.stack([self.patterns[c] for c in cats])       # [n_cat, 24]

    def multipliers(self, t_min: float) -> np.ndarray:
        h = (t_min / 60.0) % 24.0
        h0 = int(math.floor(h)) % 24
        h1 = (h0 + 1) % 24
        f = h - math.floor(h)
        row = self._table[:, h0] * (1.0 - f) + self._table[:, h1] * f
        return row[self._cat_idx]

    def expected(self, t_min: float) -> np.ndarray:
        """Expected demand of every group at simulated minute t, L/s."""
        return self.base * self.multipliers(t_min)

    def window_mean(self, t_end_min: float, ticks: int) -> np.ndarray:
        """Mean expected demand over the `ticks` ticks ending at t_end (inclusive)."""
        ts = [t_end_min - k * config.TICK_MINUTES for k in range(ticks)]
        return np.mean([self.expected(t) for t in ts], axis=0)


class DemandSampler:
    """Seeded multiplicative noise: lognormal per group and per tick, times a
    lognormal building-wide factor. One draw per call, independent of anything
    the operator does, so the same seed reproduces the same day."""

    def __init__(self, model: DemandModel, seed: int, node_cv: float = config.DEMAND_NODE_CV,
                 global_cv: float = config.DEMAND_GLOBAL_CV):
        self.model = model
        self.rng = np.random.default_rng(seed)
        self.s_node = math.sqrt(math.log(1.0 + node_cv ** 2))
        self.s_glob = math.sqrt(math.log(1.0 + global_cv ** 2))

    def sample(self, t_min: float) -> np.ndarray:
        n = len(self.model.base)
        z = self.rng.standard_normal(n + 1)
        node = np.exp(self.s_node * z[:n] - 0.5 * self.s_node ** 2)
        glob = math.exp(self.s_glob * z[n] - 0.5 * self.s_glob ** 2)
        return self.model.expected(t_min) * node * glob
