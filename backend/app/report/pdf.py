"""PDF incident report (ReportLab).

Built only from the stored session record and its workflow events, so the
report can be regenerated for any past session and always matches what the
application showed. White and blue, no decoration.
"""
from __future__ import annotations

import datetime as dt
import io

from reportlab.graphics.shapes import Drawing, Line, Rect, String
from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import KeepTogether, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from .. import config

BG = colors.HexColor("#FFFFFF")
SURFACE = colors.HexColor("#F4F7FB")
INK = colors.HexColor("#0F1B2D")
MUTED = colors.HexColor("#53647B")
RULE = colors.HexColor("#E3E9F1")
BLUE = colors.HexColor("#1D4ED8")
SOFT = colors.HexColor("#BFD3F5")
OK = colors.HexColor("#2F6B3A")
WARN = colors.HexColor("#B45309")
BAD = colors.HexColor("#B42318")
WATER = colors.HexColor("#1F6F8B")

W, H = A4
MARGIN = 18 * mm
CONTENT_W = W - 2 * MARGIN
DISCLAIMER = ("Simulated hydraulic network, not actual campus engineering drawings. Every reading, flow, pressure "
              "and energy figure in this report comes from a simulation.")

S = {
    "eyebrow": ParagraphStyle("eyebrow", fontName="Helvetica", fontSize=7.5, leading=10, textColor=MUTED),
    "title": ParagraphStyle("title", fontName="Helvetica-Bold", fontSize=24, leading=28, textColor=INK),
    "lead": ParagraphStyle("lead", fontName="Helvetica", fontSize=11, leading=15.5, textColor=INK),
    "h2": ParagraphStyle("h2", fontName="Helvetica-Bold", fontSize=11.5, leading=15, textColor=INK, spaceBefore=4),
    "body": ParagraphStyle("body", fontName="Helvetica", fontSize=9, leading=13, textColor=INK, alignment=TA_LEFT),
    "small": ParagraphStyle("small", fontName="Helvetica", fontSize=7.8, leading=10.6, textColor=MUTED),
    "cell": ParagraphStyle("cell", fontName="Helvetica", fontSize=8, leading=10.4, textColor=INK),
    "cellb": ParagraphStyle("cellb", fontName="Helvetica-Bold", fontSize=8, leading=10.4, textColor=INK),
    "head": ParagraphStyle("head", fontName="Helvetica", fontSize=6.8, leading=9, textColor=MUTED),
    "kpi": ParagraphStyle("kpi", fontName="Helvetica-Bold", fontSize=15, leading=18, textColor=INK),
    "kpil": ParagraphStyle("kpil", fontName="Helvetica", fontSize=6.8, leading=9, textColor=MUTED),
}


def _esc(text) -> str:
    return str(text).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def _p(text, style="cell") -> Paragraph:
    return Paragraph(_esc(text), S[style])


def _head(*labels) -> list:
    return [Paragraph(_esc(x).upper(), S["head"]) for x in labels]


def _table(rows: list, widths: list, zebra: bool = False, extra: list | None = None) -> Table:
    t = Table(rows, colWidths=widths, repeatRows=1)
    style = [
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LINEBELOW", (0, 0), (-1, 0), 0.6, BLUE),
        ("LINEBELOW", (0, 1), (-1, -1), 0.3, RULE),
        ("TOPPADDING", (0, 0), (-1, -1), 3.2), ("BOTTOMPADDING", (0, 0), (-1, -1), 3.2),
        ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 6),
    ]
    if zebra:
        for i in range(2, len(rows), 2):
            style.append(("BACKGROUND", (0, i), (-1, i), SURFACE))
    t.setStyle(TableStyle(style + (extra or [])))
    return t


def _section(title: str, eyebrow: str, first=None) -> list:
    """Section heading. Passing the first flowable keeps the heading on the same page as its content."""
    head = [Spacer(1, 7 * mm), Paragraph(_esc(eyebrow).upper(), S["eyebrow"]), Paragraph(_esc(title), S["h2"]),
            Spacer(1, 1.5 * mm)]
    return [KeepTogether(head + [first])] if first is not None else head


def _sentence(text: str) -> str:
    return text[:1].upper() + text[1:]


def _kpis(items: list) -> Table:
    cells = [[Paragraph(_esc(v), S["kpi"]) for _, v in items], [Paragraph(_esc(k).upper(), S["kpil"]) for k, _ in items]]
    t = Table(cells, colWidths=[CONTENT_W / len(items)] * len(items))
    t.setStyle(TableStyle([
        ("LINEABOVE", (0, 0), (-1, 0), 0.6, BLUE), ("LINEBELOW", (0, 1), (-1, 1), 0.3, RULE),
        ("TOPPADDING", (0, 0), (-1, 0), 6), ("BOTTOMPADDING", (0, 1), (-1, 1), 6),
        ("LEFTPADDING", (0, 0), (-1, -1), 0), ("VALIGN", (0, 0), (-1, -1), "TOP"),
    ]))
    return t


def _bars(pairs: list) -> Drawing:
    """Before/after bars. pairs = [(label, unit, before, after)]."""
    row_h, label_w, bar_w = 34, 120, CONTENT_W - 120 - 86    # 86 pt keeps the value labels inside the frame
    d = Drawing(CONTENT_W, row_h * len(pairs) + 6)
    for i, (label, unit, before, after) in enumerate(pairs):
        y = row_h * (len(pairs) - 1 - i) + 6
        top = max(before, after, 1e-9)
        d.add(String(0, y + 15, label, fontName="Helvetica", fontSize=8, fillColor=INK))
        d.add(String(0, y + 4, unit, fontName="Helvetica", fontSize=6.8, fillColor=MUTED))
        d.add(Rect(label_w, y + 14, bar_w * before / top, 8, fillColor=SOFT, strokeColor=None))
        d.add(Rect(label_w, y + 3, max(bar_w * after / top, 0.6), 8, fillColor=BLUE, strokeColor=None))
        d.add(String(label_w + bar_w + 6, y + 15, f"{before:.2f}  do nothing", fontName="Helvetica", fontSize=7,
                     fillColor=MUTED))
        d.add(String(label_w + bar_w + 6, y + 4, f"{after:.2f}  recommended", fontName="Helvetica-Bold", fontSize=7,
                     fillColor=INK))
        d.add(Line(0, y, CONTENT_W, y, strokeColor=RULE, strokeWidth=0.3))
    return d


def _page(canvas, doc):
    canvas.saveState()
    canvas.setFillColor(BG)
    canvas.rect(0, 0, W, H, stroke=0, fill=1)
    canvas.setFillColor(BLUE)
    canvas.setFont("Helvetica-Bold", 7.5)
    canvas.drawString(MARGIN, H - 11 * mm, "AQUADETECT X")
    canvas.setFont("Helvetica", 7.5)
    canvas.setFillColor(MUTED)
    canvas.drawString(MARGIN + 62, H - 11 * mm, "/  TEAM MAZE  /  INCIDENT REPORT")
    canvas.drawRightString(W - MARGIN, H - 11 * mm, doc.aqx_session)
    canvas.setStrokeColor(BLUE)
    canvas.setLineWidth(0.6)
    canvas.line(MARGIN, H - 13 * mm, W - MARGIN, H - 13 * mm)
    canvas.setStrokeColor(RULE)
    canvas.setLineWidth(0.3)
    canvas.line(MARGIN, 14 * mm, W - MARGIN, 14 * mm)
    canvas.setFont("Helvetica", 6.6)
    canvas.setFillColor(MUTED)
    canvas.drawString(MARGIN, 10 * mm, "Simulated hydraulic network, not actual campus engineering drawings. "
                                       "All readings are simulated.")
    canvas.drawRightString(W - MARGIN, 10 * mm, f"Page {doc.page}")
    canvas.restoreState()


def _benchmark(ev: dict) -> list:
    """The seeded comparison of AquaDetect X with the two baselines, as the application reported it."""
    methods = {m["id"]: m for m in ev["methods"]}
    order = [k for k in ("baseline_a", "baseline_b", "aquadetect") if k in methods]

    def pct(v):
        return "n/a" if v is None else f"{v:.0%}"

    def num(v, unit="", digits=2):
        return "n/a" if v is None else f"{v:.{digits}f}{unit}"

    lines = [
        ("Leak detection precision", lambda m: pct(m["detection"]["precision"])),
        ("Leak detection recall", lambda m: pct(m["detection"]["recall"])),
        ("Mean detection delay", lambda m: num(m["detection"]["mean_delay_min"], " min", 0)),
        ("Exact pipe found", lambda m: pct(m["localization"]["pipe_accuracy"])),
        ("Right zone found", lambda m: pct(m["localization"]["zone_accuracy"])),
        ("Extra readings per incident", lambda m: f"{m['measurements']['mean_count']:.1f} ({m['measurements']['mean_cost_min']:.0f} min)"),
        ("Response succeeded", lambda m: pct(m["response"]["success_rate"])),
        ("Water lost per leak", lambda m: num(m["response"]["mean_water_loss_m3"], " m3")),
        ("Pump energy per leak", lambda m: num(m["response"]["mean_pump_energy_kwh"], " kWh")),
        ("Unserved demand", lambda m: num(m["response"]["mean_unserved_m3"], " m3")),
        ("Pressure violations", lambda m: str(m["response"]["pressure_violations"])),
        ("Unnecessary interventions", lambda m: str(m["response"]["unnecessary_interventions"])),
    ]
    rows = [_head("Measure", *(methods[k]["name"] for k in order))]
    for label, get in lines:
        rows.append([_p(label)] + [_p(get(methods[k]), "cellb" if k == "aquadetect" else "cell") for k in order])
    widths = [CONTENT_W * 0.37] + [CONTENT_W * 0.63 / len(order)] * len(order)
    comp = ev.get("composition") or {}
    who = ", ".join(f"{v} {k}" for k, v in comp.items()) if isinstance(comp, dict) else ""
    note = (f"{ev['n_cases']} seeded cases{f' ({who})' if who else ''}, {ev.get('horizon_h', '')} simulated hours "
            f"each, seed {ev['seed']}, the same cases for every method. "
            + " ".join(m["name"] + ": " + m["description"] for m in (methods[k] for k in order)))
    out = _section("How it compares", "Benchmark", _table(rows, widths, zebra=True))
    out.append(Paragraph(_esc(note), S["small"]))
    return out


def build_report(record: dict, events: list, net, building: dict, evaluation: dict | None = None) -> bytes:
    """Render the incident report for a stored session. Returns PDF bytes."""
    inc = record["incident"]
    an, f, plan = inc.get("anomaly"), inc.get("investigation"), inc.get("plan")
    ver, truth, cmp_ = inc.get("verification"), inc.get("truth"), inc.get("comparison")
    eng = record["engine"]
    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=A4, leftMargin=MARGIN, rightMargin=MARGIN, topMargin=19 * mm,
                            bottomMargin=19 * mm, title=f"AquaDetect X incident report {inc['id']}",
                            author="AquaDetect X, Team MAZE")
    doc.aqx_session = record["id"]
    el: list = []

    # ---- title
    parts = [p.strip() for p in (record["headline"] or "Incident report").split("·")]
    el += [Paragraph("INCIDENT " + _esc(inc["id"]) + "  /  " + _esc(record["scenario_title"]).upper(), S["eyebrow"]),
           Spacer(1, 2 * mm), Paragraph(_esc(parts[0]), S["title"]), Spacer(1, 2 * mm)]
    if len(parts) > 1:
        el += [Paragraph(_esc(". ".join(_sentence(p) for p in parts[1:]) + "."), S["body"]), Spacer(1, 2 * mm)]
    lead = f["conclusion"] if f else "The investigation had not finished when this report was generated."
    el += [Paragraph(_esc(lead), S["lead"]), Spacer(1, 5 * mm)]
    top = f["ranking"][0] if f and f.get("ranking") else None
    kp = [("Detected", an["clock"] if an else "-"),
          ("Classification", (f["classification"].replace("_", " ") if f else "-")),
          ("Top suspect", top["element_id"] if top else "-"),
          ("Posterior", f"{top['probability']:.0%}" if top else "-"),
          ("Evidence cost", f"{f['cost_min']:.0f} min" if f else "-")]
    el += [_kpis(kp), Spacer(1, 3 * mm)]
    eng_txt = (f"language model ({eng.get('provider')} {eng.get('model')})" if eng["mode"] == "llm"
               else "built-in decision policy (no language model)")
    el += [Paragraph(_esc(f"{building['name']}, {building['building']}. Scenario seed {record['seed']}. "
                          f"Decision engine: {eng_txt}. Session {record['id']}, started {record['started_at']}. "
                          f"Report generated {dt.datetime.now(dt.timezone.utc).strftime('%Y-%m-%d %H:%M UTC')}."),
                     S["small"]),
           Spacer(1, 1.5 * mm), Paragraph(_esc(DISCLAIMER), S["small"])]

    # ---- anomaly
    if an:
        el += _section("Anomaly evidence", "1  Detect", Paragraph(_esc(
            f"{an['method']}. Score {an['score']:.1f} against a threshold of {an['threshold']:.1f}; "
            f"{an['confidence']:.1%} of held-out normal operation scores lower."), S["body"]))
        el += [Spacer(1, 2 * mm)]
        rows = [_head("Sensor", "Observed", "Expected", "Residual", "z")]
        for s in an["affected_sensors"]:
            rows.append([_p(f"{s['label']} ({s['sensor_id']})"), _p(f"{s['observed']:.3f} {s['unit']}"),
                         _p(f"{s['expected']:.3f}"), _p(f"{s['residual']:+.3f}"), _p(f"{s['z']:+.1f}")])
        el.append(_table(rows, [CONTENT_W * x for x in (0.44, 0.17, 0.14, 0.14, 0.11)]))
        for line in an["evidence"]:
            el.append(Paragraph("&bull;&nbsp; " + _esc(line), S["small"]))

    # ---- investigation
    if f:
        el += _section("Investigation", "2  Investigate", Paragraph(_esc(
            f"Status {f['status'].replace('_', ' ')}; stop reason {f['stop_reason'].replace('_', ' ')}. "
            f"{f['hypotheses_tested']} hypotheses simulated in {f['simulations_run']} hydraulic solves over "
            f"{f['steps']} decision steps. Posterior entropy went from {f['entropy_bits']['initial']:.2f} to "
            f"{f['entropy_bits']['final']:.2f} bits. Leak versus demand surge: {f['classification'].replace('_', ' ')} "
            f"at {f['classification_probability']:.0%}."), S["body"]))
        el += [Spacer(1, 2 * mm)]
        rows = [_head("Rank", "Hypothesis", "Zone", "Posterior", "Size", "Fit chi2 / dof")]
        for i, r in enumerate(f["ranking"][:5], start=1):
            rows.append([_p(str(i)), _p(f"{r['label']} ({r['element_id']})", "cellb" if i == 1 else "cell"),
                         _p(r["zone"]), _p(f"{r['probability']:.1%}"), _p(f"{r['best_magnitude_lps']:.3f} L/s"),
                         _p(f"{r['fit']['chi2']:.1f} / {r['fit']['dof']}")])
        el.append(_table(rows, [CONTENT_W * x for x in (0.07, 0.45, 0.12, 0.12, 0.12, 0.12)]))
        if f["measurements"]:
            el += [Spacer(1, 3 * mm), Paragraph("Evidence requested by the agent", S["cellb"]), Spacer(1, 1 * mm)]
            rows = [_head("#", "Measurement point", "Read", "No-fault", "Info gain", "Cost", "Entropy")]
            for i, m in enumerate(f["measurements"], start=1):
                rows.append([_p(str(i)), _p(f"{m['label']} ({m['sensor_id']})"), _p(f"{m['value']:.3f} {m['unit']}"),
                             _p(f"{m['expected_no_fault']:.3f}"), _p(f"{m['eig_bits']:.2f} bit"),
                             _p(f"{m['cost_min']:.0f} min"),
                             _p(f"{m['entropy_before_bits']:.2f} to {m['entropy_after_bits']:.2f}")])
            el.append(_table(rows, [CONTENT_W * x for x in (0.05, 0.40, 0.13, 0.10, 0.11, 0.08, 0.13)]))
            el.append(Paragraph(_esc(f"{len(f['measurements'])} of {net.raw['meta']['counts']['on_demand_points']} "
                                     f"available points were read, {f['cost_min']:.0f} of {f['budget_min']:.0f} "
                                     "technician-minutes."), S["small"]))
        else:
            el.append(Paragraph("No on-demand measurement was requested.", S["small"]))

    # ---- plan
    if plan:
        el += _section("Response plan", "3  Plan", Paragraph(_esc(plan["rationale"]), S["body"]))
        el += [Spacer(1, 2 * mm)]
        rows = [_head("Option", "Water lost", "Pump energy", "Unserved", "Min press.", "Isolates", "Safety", "Rank")]
        extra = []
        for i, o in enumerate(plan["interventions"], start=1):
            oc, sf = o.get("outcome"), o.get("safety")
            name = f"{o['id']}  {o['title']}"
            rec = o["id"] == plan["recommended_id"]
            if oc is None:
                rows.append([_p(name), _p("not simulated"), _p(""), _p(""), _p(""), _p(""), _p(""), _p("")])
                continue
            safe = "passed" if sf and sf["passed"] else "rejected" if sf else "-"
            rows.append([_p(name, "cellb" if rec else "cell"),
                         _p(f"{oc['water_loss_m3']['expected']:.2f} m³"), _p(f"{oc['pump_energy_kwh']['expected']:.2f} kWh"),
                         _p(f"{oc['unserved_demand_m3']:.2f} m³"), _p(f"{oc['min_pressure_m']:.1f} m"),
                         _p(f"{oc['leak_isolated_probability']:.0%}"), _p(safe),
                         _p((str(o["rank"]) if o.get("rank") else "-") + ("  P" if o.get("pareto") else ""))])
            if sf and not sf["passed"]:
                extra.append(("TEXTCOLOR", (6, i), (6, i), BAD))
        el.append(_table(rows, [CONTENT_W * x for x in (0.34, 0.11, 0.12, 0.10, 0.10, 0.08, 0.09, 0.06)], extra=extra))
        el.append(Paragraph(_esc(
            f"Horizon {plan['baseline']['horizon_h']:.0f} h. Rank is the weighted score over water "
            f"({plan['objective']['weights']['water']}), energy ({plan['objective']['weights']['energy']}) and "
            f"disruption ({plan['objective']['weights']['disruption']}); P marks Pareto-efficient options. "
            f"Normalisation: {plan['objective']['normalisation']}."), S["small"]))
        for r in plan["rejected"]:
            el.append(Paragraph("&bull;&nbsp; " + _esc(f"{r['id']} rejected by the safety validator. {r['reason']}"),
                                S["small"]))
        for t in plan["tradeoffs"]:
            el.append(Paragraph("&bull;&nbsp; " + _esc(t), S["small"]))
        chosen = next((o for o in plan["interventions"] if o["id"] == plan["recommended_id"]), None)
        if chosen and chosen.get("safety"):
            block = [Spacer(1, 3 * mm), Paragraph(f"Safety validation of {_esc(chosen['id'])}", S["cellb"]),
                     Spacer(1, 1 * mm)]
            rows = [_head("Check", "Result", "Detail")]
            extra = []
            for i, ch in enumerate(chosen["safety"]["checks"], start=1):
                rows.append([_p(ch["label"]), _p("passed" if ch["passed"] else "failed"), _p(ch["detail"])])
                extra.append(("TEXTCOLOR", (1, i), (1, i), OK if ch["passed"] else BAD))
            block.append(_table(rows, [CONTENT_W * x for x in (0.26, 0.10, 0.64)], extra=extra))
            el.append(KeepTogether(block))
        if chosen and chosen.get("outcome") and plan["status"] == "recommended":
            b, o = plan["baseline"], chosen["outcome"]
            w0, w1 = b["water_loss_m3"]["expected"], o["water_loss_m3"]["expected"]
            block = [Spacer(1, 4 * mm), Paragraph("Predicted effect over the repair horizon", S["cellb"]),
                     Spacer(1, 1 * mm),
                     _bars([("Water lost", "m³", w0, w1),
                            ("Pump energy", "kWh", b["pump_energy_kwh"]["expected"], o["pump_energy_kwh"]["expected"]),
                            ("Unserved demand", "m³", b["unserved_demand_m3"], o["unserved_demand_m3"])]),
                     Paragraph(_esc(
                         f"Assumption, not simulated: at {config.EMBEDDED_ENERGY_KWH_PER_M3:.1f} kWh per m³ for "
                         f"desalination and supply, the avoided loss of {max(w0 - w1, 0):.2f} m³ also avoids about "
                         f"{max(w0 - w1, 0) * config.EMBEDDED_ENERGY_KWH_PER_M3:.1f} kWh upstream."), S["small"])]
            el.append(KeepTogether(block))

    # ---- execution and verification
    appr, ex = inc.get("approval"), inc.get("executed")
    if ex:
        acts = "; ".join(_action_text(a, net) for a in ex["actions"]) or "no hydraulic action"
        text = (f"Operator approved {ex['intervention_id']} ({ex['title']}). Applied to the simulated twin only: "
                f"{acts}.")
    elif appr and appr["status"] == "rejected":
        text = "The operator rejected the proposed intervention. Nothing was applied."
    elif plan and plan["status"] == "no_action":
        text = "No intervention was proposed, so nothing was executed."
    else:
        text = "No intervention had been approved when this report was generated."
    el += _section("Execution and verification", "4  Verify", Paragraph(_esc(text), S["body"]))
    if ver:
        el += [Spacer(1, 2 * mm)]
        rows = [_head("Metric", "Before", "Predicted after", "Observed after")]
        for m in ver["metrics"]:
            rows.append([_p(m["name"]), _p(f"{m['before']:.3f} {m['unit']}"),
                         _p(f"{m['predicted_after']:.3f} {m['unit']}"), _p(f"{m['observed_after']:.3f} {m['unit']}")])
        el.append(_table(rows, [CONTENT_W * x for x in (0.40, 0.20, 0.20, 0.20)]))
        verdict = {"verified": "Verified", "partial": "Matches the prediction, anomaly not eliminated",
                   "not_resolved": "Not resolved"}.get(ver["status"], ver["status"])
        el.append(Paragraph(_esc(f"{verdict}, judged over {ver['window_ticks']} ticks "
                                 f"({ver['window_ticks'] * config.TICK_MINUTES} simulated minutes) after the "
                                 f"intervention. {ver['summary']}"), S["small"]))

    # ---- ground truth
    if truth and cmp_:
        if truth["kind"] == "none":
            first = "No fault was injected in this run."
        else:
            what = "Leak on" if truth["kind"] == "leak" else "Demand surge at"
            first = (f"{what} {truth['label']} ({truth['element_id']}), zone {truth['zone']}, "
                     f"{truth['magnitude_lps']:.3f} L/s.")
        el += _section("Ground truth", "5  Reveal", Paragraph(_esc(first), S["body"]))
        el.append(Paragraph(_esc(cmp_["verdict"]), S["body"]))
        bits = []
        if cmp_.get("rank_of_truth"):
            bits.append(f"true element ranked {cmp_['rank_of_truth']}")
        if cmp_.get("detection_delay_min") is not None:
            bits.append(f"detected {cmp_['detection_delay_min']:.0f} simulated minutes after injection")
        if cmp_.get("magnitude_error_lps") is not None:
            bits.append(f"size estimate off by {cmp_['magnitude_error_lps']:+.3f} L/s")
        if bits:
            el.append(Paragraph(_esc(_sentence("; ".join(bits)) + "."), S["small"]))
    else:
        el += _section("Ground truth", "5  Reveal", Paragraph(
            "The ground truth had not been revealed when this report was generated.", S["body"]))

    # ---- trace
    calls = [e for e in events if e["type"] == "tool_result"]
    by_tool: dict = {}
    for e in calls:
        t = by_tool.setdefault((e["actor"], e["tool"]), [0, 0.0, 0])
        t[0] += 1
        t[1] += e.get("duration_ms") or 0.0
        t[2] += 1 if e["status"] == "rejected" else 0
    rows = [_head("Agent", "Tool", "Calls", "Compute", "Rejected")]
    for (actor, tool), (n, ms, rej) in sorted(by_tool.items()):
        rows.append([_p(actor.replace("_", " ")), _p(tool), _p(str(n)), _p(f"{ms:.0f} ms"), _p(str(rej) if rej else "")])
    note = Paragraph(_esc(f"{len(events)} recorded events, {len(calls)} tool calls. Durations are the measured "
                          "compute time of each tool; a tool that reuses an earlier simulation shows close to zero. "
                          "The same records drive the replay in the application."), S["small"])
    if len(rows) > 1:
        el += _section("Workflow trace", "Appendix",
                       _table(rows, [CONTENT_W * x for x in (0.26, 0.38, 0.10, 0.14, 0.12)]))
        el.append(note)
    else:
        el += _section("Workflow trace", "Appendix", note)

    if evaluation and evaluation.get("methods"):
        el += _benchmark(evaluation)

    doc.build(el, onFirstPage=_page, onLaterPages=_page)
    return buf.getvalue()


def _action_text(a: dict, net) -> str:
    if a["type"] == "close_valve":
        return f"closed {a['target']} ({net.valve_by_id[a['target']]['label']})"
    if a["type"] == "open_valve":
        return f"opened {a['target']} ({net.valve_by_id[a['target']]['label']})"
    if a["type"] == "set_pump_speed":
        return f"pump speed set to {a['value']:.2f}"
    if a["type"] == "dispatch":
        return f"crew dispatched to {a.get('target')}"
    return f"work scheduled for {a.get('note')}"
