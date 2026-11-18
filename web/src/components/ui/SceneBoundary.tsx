"use client";

import { Component, type ReactNode } from "react";

/** Keeps the page usable if the 3D view cannot start (no WebGL, lost context, missing model). */
export class SceneBoundary extends Component<{ children: ReactNode; label?: string }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="absolute inset-0 grid place-items-center p-8 text-center">
        <div>
          <p className="text-[15px] font-medium">The 3D view could not start</p>
          <p className="mx-auto mt-2 max-w-[38ch] text-[13px] leading-relaxed text-fg-2">
            {this.props.label ?? "This browser or device did not provide WebGL."} The panels still show every value as
            text.
          </p>
          <button type="button" onClick={() => this.setState({ failed: false })} className="mt-4 text-[13px] font-medium underline underline-offset-2">
            Try again
          </button>
        </div>
      </div>
    );
  }
}
