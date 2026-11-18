"""Shared fixtures. Tests run on the built-in policy engine unless a test installs a model double."""
import os
import sys
from pathlib import Path

os.environ["AQX_ENGINE"] = "auto"
os.environ.pop("ANTHROPIC_API_KEY", None)
os.environ.pop("ANTHROPIC_AUTH_TOKEN", None)
os.environ["AQX_PACING_MS"] = "0"
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import warnings  # noqa: E402

import numpy as np  # noqa: E402
import pytest  # noqa: E402

warnings.filterwarnings("ignore")

from app import config  # noqa: E402
from app.detect.mewma import CONFIRM_TICKS, MewmaDetector, load_baseline  # noqa: E402
from app.network.model import load_network  # noqa: E402
from app.sim.epanet import HydraulicModel  # noqa: E402
from app.sim.gateway import ObservationGateway  # noqa: E402
from app.sim.nominal import NominalModel  # noqa: E402
from app.sim.plant import Fault, Plant  # noqa: E402


@pytest.fixture(scope="session")
def net():
    return load_network()


@pytest.fixture(scope="session")
def nominal(net):
    return NominalModel(net)


@pytest.fixture(scope="session")
def baseline(net, nominal):
    return load_baseline(net, nominal)


@pytest.fixture(scope="session")
def sim(net):
    return HydraulicModel(net, label="test-simulation")


@pytest.fixture()
def model(net):
    m = HydraulicModel(net, label="test-model")
    yield m
    m.close()


class Scene:
    """A plant with a fault, run until the evidence window is frozen."""

    def __init__(self, net, nominal, baseline, fault: Fault | None, seed: int = 5, hour: float = 9.5):
        self.net = net
        self.plant = Plant(net, demand_seed=seed)
        self.gateway = ObservationGateway(self.plant, noise_seed=seed + 1)
        self.detector = MewmaDetector(baseline)
        tel = np.array(net.telemetry_idx)
        t_inj = hour * 60.0
        t = t_inj - 60.0
        self.alarm_t = None
        left = None
        self.t = t
        while t < t_inj + 600.0:
            if fault is not None and t == t_inj:
                self.plant.inject(fault, t)
            self.plant.step(t)
            obs = self.gateway.observe_tick()
            st = self.detector.update(t, obs, nominal.expected_channels(t)[tel])
            self.t = t
            if self.alarm_t is None and st.alarm and t >= t_inj:
                self.alarm_t = t
                self.state = st
                left = config.EVIDENCE_WINDOW_TICKS - CONFIRM_TICKS
            elif self.alarm_t is not None:
                left -= 1
                if left <= 0:
                    break
            t += config.TICK_MINUTES
        self.window = self.gateway.freeze_window() if self.alarm_t is not None else None

    def close(self):
        self.plant.close()


@pytest.fixture()
def scene_factory(net, nominal, baseline):
    made = []

    def make(fault, seed=5, hour=9.5):
        s = Scene(net, nominal, baseline, fault, seed, hour)
        made.append(s)
        return s

    yield make
    for s in made:
        s.close()
