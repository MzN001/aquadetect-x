"""What an agent's tools are allowed to touch.

The context deliberately has no reference to the plant. Observations come only
through the gateway; hydraulics come only from the nominal model and a private
simulation instance.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Callable

from ..detect.mewma import Baseline
from ..network.model import Network
from ..sim.epanet import HydraulicModel
from ..sim.gateway import ObservationGateway
from ..sim.nominal import NominalModel


def _noop(**_kwargs) -> dict:
    return {}


@dataclass
class ToolContext:
    net: Network
    nominal: NominalModel
    sim: HydraulicModel                    # private EPANET project for hypothesis / intervention runs
    gateway: ObservationGateway
    baseline: Baseline
    emit: Callable[..., dict] = _noop      # workflow event sink
    now_min: Callable[[], float] = lambda: 0.0
    known_state: Callable[[], tuple] = lambda: ({}, 0.0)     # (valve commands, pump speed) issued so far
    on_belief: Callable[[dict], None] = lambda _b: None      # tells the twin what the agent currently believes
