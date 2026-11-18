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

function Dot({ state, dark }: { state: NodeState; dark?: boolean }) {
  const tone =
    state.status === "rejected" || state.status === "failed"
      ? "bg-fault"
      : state.active
        ? dark
          ? "bg-paper"
          : "bg-ink"
        : state.visited
          ? dark
            ? "bg-paper/70"
            : "bg-ink/70"
          : dark
            ? "bg-paper/25"
            : "bg-ink/15";
  return (
    <span
      aria-hidden
      className={cn(
        "mt-[5px] size-2 shrink-0 rounded-full",
        tone,
        state.active && "animate-pulse-soft",
      )}
    />
  );
}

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

function Meta({ state }: { state: NodeState }) {
  if (!state.visited) return null;
  const parts = [
    state.calls
      ? `${state.calls} call${state.calls === 1 ? "" : "s"}`
      : `${state.events} event${state.events === 1 ? "" : "s"}`,
  ];
  if (state.totalMs > 0) parts.push(duration(state.totalMs));
  return (
    <span className="num shrink-0 whitespace-nowrap text-[10px] opacity-70">
      {parts.join(" · ")}
    </span>
  );
}

/** Safety rejections get their own badge so they never squeeze the node title. */
function Rejected({ state }: { state: NodeState }) {
  if (!state.rejected) return null;
  return (
    <span className="absolute -top-2 right-3 bg-fault px-1.5 py-0.5 font-mono text-[9.5px] uppercase leading-none tracking-[0.08em] text-paper">
      {state.rejected} rejected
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
        "relative cursor-pointer border bg-surface px-3.5 py-3 text-ink transition-[border-color,box-shadow,opacity] duration-300",
        state.active
          ? "border-ink shadow-[0_0_0_3px_rgb(23_23_23/0.08)]"
          : selected
            ? "border-ink"
            : state.visited
              ? "border-line-strong"
              : "border-line opacity-70",
      )}
    >
      <Handles kind="stage" />
      <Rejected state={state} />
      <div className="flex items-start gap-2.5">
        <Dot state={state} />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <p className="truncate text-[13.5px] font-medium tracking-[-0.01em]">
              {def.title}
            </p>
            <Meta state={state} />
          </div>
          <p className="mt-0.5 truncate text-[11.5px] text-ink-2">
            {state.last?.title ?? def.blurb}
          </p>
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
        "relative cursor-pointer border border-dashed bg-paper px-3.5 py-3 text-ink transition-[border-color,box-shadow,opacity] duration-300",
        state.active
          ? "border-solid border-ink shadow-[0_0_0_3px_rgb(23_23_23/0.08)]"
          : selected
            ? "border-solid border-ink"
            : state.visited
              ? "border-line-strong"
              : "border-line-strong opacity-60",
      )}
    >
      <Handles kind="tool" />
      <Rejected state={state} />
      <div className="flex items-start gap-2.5">
        <Dot state={state} />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <p className="eyebrow !text-ink-2">Tool</p>
            <Meta state={state} />
          </div>
          <p className="mt-0.5 truncate text-[13px] font-medium tracking-[-0.01em]">
            {def.title}
          </p>
          <p className="mt-0.5 truncate text-[11.5px] text-ink-2">
            {state.last?.title ?? def.blurb}
          </p>
        </div>
      </div>
    </div>
  );
}

function AgentNode({ data }: NodeProps<FlowNode>) {
  const { def, state, selected, engine, work } = data;
  return (
    <div
      style={{ width: def.w }}
      title={def.blurb}
      className={cn(
        "relative cursor-pointer bg-ink px-4 py-3.5 text-paper transition-[box-shadow,opacity] duration-300",
        state.active
          ? "shadow-[0_0_0_4px_rgb(23_23_23/0.16)]"
          : selected
            ? "shadow-[0_0_0_2px_var(--paper),0_0_0_3px_var(--ink)]"
            : !state.visited && "opacity-90",
      )}
    >
      <Handles kind="agent" />
      {state.active && (
        <span
          aria-hidden
          className="absolute inset-0 animate-pulse-soft border border-paper/50"
        />
      )}
      <div className="flex items-center justify-between gap-3">
        <p className="font-mono text-[10.5px] uppercase tracking-[0.1em] text-paper/60">
          {def.index}
        </p>
        <p className="font-mono text-[10px] uppercase tracking-[0.08em] text-paper/60">
          {engine}
        </p>
      </div>
      <div className="mt-2 flex items-start gap-2.5">
        <Dot state={state} dark />
        <p className="text-[16px] font-medium leading-tight tracking-[-0.02em]">
          {def.title}
        </p>
      </div>
      <p className="mt-2 line-clamp-2 min-h-[2.6em] text-[11.5px] leading-[1.3] text-paper/70">
        {state.last?.title ?? def.blurb}
      </p>
      <div className="mt-2 flex items-center justify-between border-t border-paper/15 pt-2 text-paper/70">
        {state.visited ? (
          <span className="num whitespace-nowrap text-[10px] opacity-70">
            {work?.calls ?? 0} tool call{work?.calls === 1 ? "" : "s"}
            {work && work.ms > 0 ? ` · ${duration(work.ms)}` : ""}
          </span>
        ) : (
          <span className="font-mono text-[10px] uppercase tracking-[0.08em]">
            Waiting
          </span>
        )}
      </div>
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
    borderRadius: 0,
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
          stroke: done || active ? "var(--ink)" : "var(--line-strong)",
          strokeWidth: done || active ? 1.25 : 1,
          strokeDasharray: data?.loop ? "4 4" : undefined,
          transition: "stroke 300ms",
        }}
      />
      {active && (
        <>
          <path
            d={path}
            fill="none"
            stroke="var(--ink)"
            strokeWidth={2}
            strokeDasharray="6 6"
            style={{ animation: "aqx-dash 0.6s linear infinite" }}
          />
          <circle r={3.6} fill="var(--ink)">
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
              "pointer-events-none absolute whitespace-nowrap bg-paper px-1.5 font-mono text-[9.5px] uppercase tracking-[0.08em]",
              done ? "text-fault" : "text-ink-2",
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
const FIT = { padding: { x: "28px", y: "22px" } } as const;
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
        const color = done || active ? "#171717" : "#c9c2b4";
        const arrow = {
          type: MarkerType.ArrowClosed,
          width: 15,
          height: 15,
          color,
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
    <div ref={wrap} className="h-full w-full">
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
          gap={22}
          size={1}
          color="#d5cec0"
        />
      </ReactFlow>
    </div>
  );
}
