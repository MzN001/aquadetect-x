"use client";

import {
  Background,
  BackgroundVariant,
  BaseEdge,
  EdgeLabelRenderer,
  getSmoothStepPath,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
  type ReactFlowInstance,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { Activity, Check, ScanSearch } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { cn, duration } from "@/lib/format";
import type { WorkflowNodeId } from "@/lib/types";
import {
  EDGES,
  NODES,
  type AgentWork,
  type FlowNodeDef,
  type GraphState,
  type NodeState,
} from "./graph";
import { NODE_ICON } from "./icons";

type NodeData = {
  def: FlowNodeDef;
  state: NodeState;
  selected: boolean;
  engine: string;
  work?: AgentWork;
};
type FlowNode = Node<NodeData>;
type EdgeData = {
  active: boolean;
  done: boolean;
  reverse: boolean;
  loop: boolean;
  label?: string;
};
type FlowEdge = Edge<EdgeData>;

/** Edge colours: blue for the path taken, brighter for the step in progress, grey for what has not run. */
const STROKE = { active: "#2563eb", done: "#60a5fa", idle: "#cbd6e4" };

const failedOf = (s: NodeState) => s.status === "rejected" || s.status === "failed";

function Handles({ kind }: { kind: FlowNodeDef["kind"] }) {
  return (
    <>
      <Handle id="t" type="target" position={Position.Top} />
      <Handle id="b" type="source" position={Position.Bottom} />
      <Handle id="r" type="source" position={Position.Right} />
      <Handle
        id="l"
        type={kind === "stage" ? "source" : "target"}
        position={Position.Left}
      />
    </>
  );
}

function IconTile({ id, state }: { id: string; state: NodeState }) {
  const Icon = NODE_ICON[id] ?? Activity;
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-8 shrink-0 place-items-center rounded-[10px] transition-colors duration-300",
        failedOf(state)
          ? "bg-fault/10 text-fault ring-1 ring-inset ring-fault/20"
          : state.active
            ? "bg-gradient-to-b from-brand-500 to-brand-700 text-white shadow-[0_6px_14px_-6px_rgb(37_99_235/0.8)]"
            : state.visited
              ? "bg-gradient-to-b from-brand-50 to-[#e4eeff] text-brand-600 ring-1 ring-inset ring-brand-100"
              : "bg-bg-2 text-ink-3 ring-1 ring-inset ring-line",
      )}
    >
      <Icon className="size-4" strokeWidth={2} />
    </span>
  );
}

/** The corner mark: a pulse while the step runs and a red count for safety rejections. Finished steps
 *  already read as finished from their colour, so they carry no extra mark. */
function Flag({ state }: { state: NodeState }) {
  if (state.rejected)
    return (
      <span className="absolute -top-2.5 right-3 rounded-full bg-fault px-2 py-[3px] font-mono text-[9.5px] font-medium uppercase leading-none tracking-[0.06em] text-white shadow-[0_2px_6px_rgb(179_38_30/0.35)]">
        {state.rejected} rejected
      </span>
    );
  if (state.active)
    return (
      <span aria-hidden className="absolute -right-1 -top-1 flex size-3">
        <span className="absolute inline-flex size-full animate-ping rounded-full bg-brand-400 opacity-70" />
        <span className="relative inline-flex size-3 rounded-full border-2 border-white bg-brand-600" />
      </span>
    );
  return null;
}

function Meta({ state }: { state: NodeState }) {
  if (!state.visited) return null;
  const parts = [
    state.calls
      ? `${state.calls} call${state.calls === 1 ? "" : "s"}`
      : `${state.events} event${state.events === 1 ? "" : "s"}`,
  ];
  if (state.totalMs > 0) parts.push(duration(state.totalMs));
  return (
    <span className="num shrink-0 whitespace-nowrap text-[10px] text-ink-2">
      {parts.join(" · ")}
    </span>
  );
}

function StageNode({ data }: NodeProps<FlowNode>) {
  const { def, state, selected } = data;
  return (
    <div
      style={{ width: def.w }}
      title={def.blurb}
      className={cn(
        "relative cursor-pointer rounded-2xl border bg-white px-3 py-2.5 text-ink transition-[border-color,box-shadow,opacity] duration-300",
        state.active
          ? "border-brand-400 shadow-[0_0_0_4px_rgb(59_130_246/0.16),0_16px_32px_-16px_rgb(29_78_216/0.6)]"
          : selected
            ? "border-brand-500 shadow-[0_0_0_3px_rgb(59_130_246/0.14),0_12px_26px_-18px_rgb(29_78_216/0.5)]"
            : state.visited
              ? "border-[#dbe5f1] shadow-[0_1px_2px_rgb(15_27_45/0.05)]"
              : "border-line opacity-55",
      )}
    >
      <Handles kind="stage" />
      <Flag state={state} />
      <div className="flex items-center gap-3">
        <IconTile id={def.id} state={state} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13.5px] font-semibold tracking-[-0.01em]">
            {def.title}
          </p>
          <div className="mt-0.5 flex items-baseline justify-between gap-2">
            <p className="min-w-0 truncate text-[11.5px] text-ink-2">
              {state.last?.title ?? def.blurb}
            </p>
            <Meta state={state} />
          </div>
        </div>
      </div>
    </div>
  );
}

function ToolNode({ data }: NodeProps<FlowNode>) {
  const { def, state, selected } = data;
  return (
    <div
      style={{ width: def.w }}
      title={def.blurb}
      className={cn(
        "relative cursor-pointer rounded-2xl border px-3 py-2.5 text-ink transition-[border-color,box-shadow,opacity] duration-300",
        state.active
          ? "border-brand-400 bg-white shadow-[0_0_0_4px_rgb(59_130_246/0.16),0_16px_32px_-16px_rgb(29_78_216/0.6)]"
          : selected
            ? "border-brand-500 bg-white shadow-[0_0_0_3px_rgb(59_130_246/0.14)]"
            : state.visited
              ? "border-brand-200/80 bg-[#f6f9ff]"
              : "border-line bg-white/90 opacity-55",
      )}
    >
      <Handles kind="tool" />
      <Flag state={state} />
      <div className="flex items-center gap-3">
        <IconTile id={def.id} state={state} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-semibold tracking-[-0.01em]">
            {def.title}
          </p>
          <div className="mt-0.5 flex items-baseline justify-between gap-2">
            <p className="min-w-0 truncate text-[11.5px] text-ink-2">
              {state.last?.title ?? def.blurb}
            </p>
            <Meta state={state} />
          </div>
        </div>
      </div>
    </div>
  );
}

function AgentNode({ data }: NodeProps<FlowNode>) {
  const { def, state, selected, work } = data;
  const Icon = NODE_ICON[def.id] ?? ScanSearch;
  // One flat colour, one status line: the agent cards are the anchors of the diagram, so they stay
  // the strongest thing on it without glows, engine tags or a second footer of numbers.
  const status = state.active
    ? "Working"
    : state.visited
      ? `Done · ${work?.calls ?? 0} tool call${work?.calls === 1 ? "" : "s"}${work && work.ms > 0 ? ` · ${duration(work.ms)}` : ""}`
      : "Waiting";
  return (
    <div
      style={{ width: def.w }}
      title={def.blurb}
      className={cn(
        "relative cursor-pointer rounded-[18px] bg-brand-700 px-4 py-3 text-white transition-[box-shadow,opacity,filter] duration-300",
        state.active
          ? "shadow-[0_0_0_4px_rgb(59_130_246/0.25),0_14px_28px_-16px_rgb(29_78_216/0.8)]"
          : selected
            ? "shadow-[0_0_0_2px_#ffffff,0_0_0_4px_var(--brand-400)]"
            : state.visited
              ? "shadow-[0_10px_24px_-16px_rgb(29_78_216/0.7)]"
              : "opacity-60 saturate-[0.6]",
      )}
    >
      <Handles kind="agent" />
      <Flag state={state} />
      <div className="flex items-center gap-2.5">
        <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-lg bg-white/15 text-white">
          <Icon className="size-4" strokeWidth={2.2} />
        </span>
        <div className="min-w-0">
          <p className="text-[10.5px] font-medium uppercase tracking-[0.08em] text-white/65">{def.index}</p>
          <p className="truncate text-[15px] font-semibold leading-tight tracking-[-0.02em]">{def.title}</p>
        </div>
      </div>
      <p className="mt-2 line-clamp-2 text-[12px] leading-[1.35] text-white/90">
        {state.last?.title ?? def.blurb}
      </p>
      <p className="num mt-2 flex items-center gap-1.5 text-[11px] text-white/70">
        {state.active && <span aria-hidden className="size-1.5 animate-pulse-soft rounded-full bg-white" />}
        {state.visited && !state.active && <Check aria-hidden className="size-3" strokeWidth={3} />}
        {status}
      </p>
    </div>
  );
}

function FlowEdgeView({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
  markerEnd,
  markerStart,
}: EdgeProps<FlowEdge>) {
  const [path, , labelY] = getSmoothStepPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    borderRadius: 10,
    offset: data?.loop ? 44 : 18,
  });
  const active = !!data?.active;
  const done = !!data?.done;
  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        markerEnd={markerEnd}
        markerStart={markerStart}
        style={{
          stroke: active ? STROKE.active : done ? STROKE.done : STROKE.idle,
          strokeWidth: active ? 2 : done ? 1.75 : 1.25,
          strokeDasharray: data?.loop ? "5 5" : undefined,
          transition: "stroke 300ms",
        }}
      />
      {active && (
        <>
          <path d={path} fill="none" stroke={STROKE.active} strokeOpacity={0.14} strokeWidth={8} strokeLinecap="round" />
          <path
            d={path}
            fill="none"
            stroke={STROKE.active}
            strokeWidth={2}
            strokeDasharray="6 6"
            style={{ animation: "aqx-dash 0.6s linear infinite" }}
          />
          <circle r={4.5} fill={STROKE.active} stroke="#ffffff" strokeWidth={1.5}>
            <animateMotion
              dur="0.85s"
              repeatCount="indefinite"
              path={path}
              keyPoints={data?.reverse ? "1;0" : "0;1"}
              keyTimes="0;1"
              calcMode="linear"
            />
          </circle>
        </>
      )}
      {data?.label && (
        <EdgeLabelRenderer>
          <span
            className={cn(
              "pointer-events-none absolute whitespace-nowrap rounded-full border bg-white px-2 py-[3px] font-mono text-[9.5px] font-medium uppercase leading-none tracking-[0.08em] shadow-[0_2px_6px_rgb(15_27_45/0.08)]",
              done ? "border-fault/30 text-fault" : "border-line text-ink-2",
            )}
            style={{
              transform: `translate(-50%, -50%) translate(${Math.min(sourceX, targetX) - 44}px, ${labelY}px) rotate(-90deg)`,
            }}
          >
            {data.label}
          </span>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

const nodeTypes = { stage: StageNode, agent: AgentNode, tool: ToolNode };
const FIT = { padding: { x: "28px", y: "24px" } } as const;
const edgeTypes = { flow: FlowEdgeView };

export function FlowDiagram({
  graph,
  selected,
  onSelect,
  engine,
}: {
  graph: GraphState;
  selected: WorkflowNodeId | null;
  onSelect: (id: WorkflowNodeId | null) => void;
  engine: string;
}) {
  const nodes = useMemo<FlowNode[]>(
    () =>
      NODES.map((def) => ({
        id: def.id,
        type: def.kind,
        position: { x: def.x, y: def.y },
        data: {
          def,
          state: graph.nodes[def.id],
          selected: selected === def.id,
          engine,
          work: graph.agents[def.id],
        },
        draggable: false,
        ariaLabel: `${def.title}. ${graph.nodes[def.id].last?.title ?? def.blurb}`,
      })),
    [graph, selected, engine],
  );

  const edges = useMemo<FlowEdge[]>(
    () =>
      EDGES.map((e) => {
        const active = graph.activeEdge === e.id;
        const done = graph.doneEdges.has(e.id);
        const arrow = {
          type: MarkerType.ArrowClosed,
          width: 14,
          height: 14,
          color: active ? STROKE.active : done ? STROKE.done : STROKE.idle,
        };
        const cur = graph.current?.edge;
        return {
          id: e.id,
          type: "flow",
          source: e.source,
          target: e.target,
          sourceHandle: e.sourceHandle,
          targetHandle: e.targetHandle,
          markerEnd: arrow,
          markerStart: e.two ? arrow : undefined,
          data: {
            active,
            done,
            loop: !!e.loop,
            label: e.label,
            reverse: active && !!cur && cur[0] === e.target,
          },
          focusable: false,
        };
      }),
    [graph],
  );

  const wrap = useRef<HTMLDivElement>(null);
  const flow = useRef<ReactFlowInstance<FlowNode, FlowEdge> | null>(null);
  const frame = useRef(0);
  const sizes = useRef<ResizeObserver | null>(null);
  // Keep the whole pipeline in view: refit when the pane resizes and when a node changes size
  // (web fonts arriving change node heights after the first fit).
  const refit = useCallback(() => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => void flow.current?.fitView(FIT));
  }, []);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(refit);
    ro.observe(el);
    let alive = true;
    void document.fonts?.ready.then(() => alive && refit());
    return () => {
      alive = false;
      cancelAnimationFrame(frame.current);
      ro.disconnect();
      sizes.current?.disconnect();
    };
  }, [refit]);

  return (
    <div
      ref={wrap}
      className="h-full w-full"
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onInit={(instance) => {
          flow.current = instance;
          sizes.current?.disconnect();
          sizes.current = new ResizeObserver(refit);
          wrap.current?.querySelectorAll(".react-flow__node").forEach((n) => sizes.current!.observe(n));
        }}
        fitView
        fitViewOptions={FIT}
        minZoom={0.35}
        maxZoom={1.5}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        zoomOnDoubleClick={false}
        onNodeClick={(_, n) => onSelect(n.id as WorkflowNodeId)}
        onPaneClick={() => onSelect(null)}
        aria-label="Agent workflow diagram"
      >
        <Background
          variant={BackgroundVariant.Dots}
          gap={24}
          size={1}
          color="#e2e8f0"
        />
      </ReactFlow>
    </div>
  );
}
