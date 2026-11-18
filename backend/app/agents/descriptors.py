"""Static descriptions of the two agents for GET /api/agents (AgentDescriptor in types.ts).

Tool names, descriptions and graph nodes are read from the same ToolSpec lists the
agent loop executes, so this page cannot drift from what actually runs.
"""
from __future__ import annotations

from .. import config
from ..inference.engine import MAGNITUDE_GRID
from ..optimize.planner import WEIGHTS


class _Stub:
    """Just enough of a session for the tool-spec factories (they only close over these)."""

    def __init__(self, net):
        self.net = net

        class _P:
            options: dict = {}
        self.planner = _P()


def agent_descriptors(net) -> list:
    from .investigation import investigation_tools
    from .response import response_tools

    stub = _Stub(net)
    inv = [{"name": t.name, "description": t.description, "node": t.node} for t in investigation_tools(stub)]
    resp = [{"name": t.name, "description": t.description, "node": t.node} for t in response_tools(stub)]
    return [
        {
            "id": "investigation_agent",
            "name": "Leak Investigation Agent",
            "objective": "Find the most plausible fault and decide which additional evidence is worth its cost.",
            "inputs": [
                "Anomaly event from the detector (score, threshold, affected sensors)",
                "Network definition and the no-fault hydraulic model",
                "Telemetry over the frozen evidence window",
                "On-demand measurement points, each with a cost in technician minutes",
            ],
            "outputs": [
                "Ranked suspects with posterior probability, estimated size and model-fit statistics",
                "Leak versus demand-surge classification",
                "Measurements requested, with expected information gain and cost",
                "Posterior history, stop reason and a recommendation for the next stage",
            ],
            "tools": inv,
            "decision_boundaries": [
                "Chooses which candidates to simulate and which measurement to request; never computes a "
                "probability itself.",
                "Sees only gateway observations and the no-fault model. It has no access to the plant or to "
                "the injected fault.",
                "Can only read measurement points that exist in the network definition, within the budget.",
                "Cannot finish early: submit_findings is refused until a stopping condition holds.",
            ],
            "stopping_conditions": [
                f"Confident: top candidate at {config.DECISIVE_ELEMENT_P:.0%}, or at "
                f"{config.CONFIDENT_ELEMENT_P:.0%} with no affordable reading worth "
                f"{config.WORTHWHILE_EIG_BITS:.2f} bit or more",
                f"Irreducible: the fault is pinned to one zone ({config.CONFIDENT_ZONE_P:.0%}) and no available "
                "point separates the candidates inside it",
                f"Nothing informative left: every affordable reading is below {config.MIN_USEFUL_EIG_BITS:.2f} bit "
                f"or below {config.MIN_USEFUL_BITS_PER_MIN:.2f} bit per technician-minute",
                f"Budget: {config.INVESTIGATION_BUDGET_MIN:.0f} technician-minutes spent",
                f"Step limit: {config.INVESTIGATION_MAX_STEPS} decision steps",
            ],
            "limits": {"max_steps": config.INVESTIGATION_MAX_STEPS,
                       "budget_min": config.INVESTIGATION_BUDGET_MIN,
                       "evidence_window_ticks": config.EVIDENCE_WINDOW_TICKS,
                       "magnitudes_per_hypothesis": len(MAGNITUDE_GRID),
                       "min_useful_eig_bits": config.MIN_USEFUL_EIG_BITS},
        },
        {
            "id": "response_agent",
            "name": "Response Planning Agent",
            "objective": "Recommend the safest and most efficient response to the suspected fault.",
            "inputs": [
                "Investigation result: ranked suspects, classification, uncertainty",
                "Valves, pump and network topology",
                "Hard operating constraints and protected fixture groups",
                "Hydraulic simulator and the water-energy optimiser",
            ],
            "outputs": [
                "Recommended intervention and the alternatives considered",
                "Predicted water loss, pump energy, unserved demand and pressure for each option, with a spread "
                "across the retained hypotheses",
                "Safety validation result for every option",
                "Rationale and trade-offs grounded in the simulated numbers",
            ],
            "tools": resp,
            "decision_boundaries": [
                "Proposes; it never executes. Actions are applied to the twin only after operator approval.",
                "Cannot recommend an option the deterministic safety validator rejected.",
                "Numbers in the plan come from the planner's simulations, not from the agent's prose.",
                "No physical equipment is ever controlled.",
            ],
            "stopping_conditions": [
                "A validated option has been submitted with submit_plan",
                f"Step limit: {config.RESPONSE_MAX_STEPS} decision steps (the best validated option is used)",
            ],
            "limits": {"max_steps": config.RESPONSE_MAX_STEPS, "horizon_h": config.REPAIR_HORIZON_H,
                       "horizon_step_min": config.HORIZON_STEP_MIN, "weight_water": WEIGHTS["water"],
                       "weight_energy": WEIGHTS["energy"], "weight_disruption": WEIGHTS["disruption"]},
        },
    ]
