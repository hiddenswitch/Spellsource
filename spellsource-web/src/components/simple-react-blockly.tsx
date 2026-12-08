import React, { forwardRef, useEffect, useRef, useState } from "react";
import Blockly, { BlocklyOptions, Theme, WorkspaceSvg } from "blockly";

export interface SimpleReactBlocklyProps {
  wrapperDivClassName: string;
  workspaceConfiguration: BlocklyOptions;
  workspaceDidChange: () => void;
  init?: (workspace: WorkspaceSvg) => void;
}

export interface SimpleReactBlocklyRef {
  workspace: WorkspaceSvg;
  innerBlocklyDiv: HTMLDivElement | null;
  refreshWorkspace: () => void;
}

export default forwardRef<SimpleReactBlocklyRef, SimpleReactBlocklyProps>((props, ref) => {
  const innerBlocklyDiv = useRef<HTMLDivElement>(null);

  const workspaceRef = useRef<WorkspaceSvg | null>(null);
  const [choosingActions, setChoosingActions] = useState(false);

  const options = props.workspaceConfiguration;
  const changeListener = useRef(props.workspaceDidChange);
  useEffect(() => {
    changeListener.current = props.workspaceDidChange;
  }, [props.workspaceDidChange]);

  const refreshWorkspace = () => {
    if (!ref || typeof ref === "function") return;

    const workspace = ref.current!.workspace;
    const state = Blockly.serialization.workspaces.save(workspace);
    const scale = workspace.getScale();
    workspace.dispose();
    const newWorkspace = Blockly.inject(innerBlocklyDiv.current!, props.workspaceConfiguration);
    workspaceRef.current = newWorkspace;
    newWorkspace.addChangeListener(() => changeListener.current());
    Blockly.serialization.workspaces.load(state, newWorkspace);
    newWorkspace.setScale(scale);
    props.init?.(newWorkspace);
    ref.current = {
      workspace: newWorkspace,
      innerBlocklyDiv: innerBlocklyDiv.current,
      refreshWorkspace,
    };
  };

  useEffect(() => {
    const workspace = Blockly.inject(innerBlocklyDiv.current!, props.workspaceConfiguration);
    workspaceRef.current = workspace;
    workspace.addChangeListener(() => changeListener.current());
    props.init?.(workspace);

    const state = { workspace, innerBlocklyDiv: innerBlocklyDiv.current, refreshWorkspace };

    if (typeof ref === "function") {
      ref(state);
    } else if (ref) {
      ref.current = state;
    }
  }, []);

  // Handle layout changes
  useEffect(refreshWorkspace, [options.horizontalLayout, options.toolboxPosition]);

  useEffect(() => {
    if (typeof ref !== "function" && ref?.current?.workspace) {
      if (props.workspaceConfiguration?.theme instanceof Theme) {
        ref.current.workspace.setTheme(props.workspaceConfiguration.theme);
      }
    }
  }, [props.workspaceConfiguration?.theme, ref]);

  return (
    <div className={`${props.wrapperDivClassName} d-flex flex-column`}>
      <div className="d-flex align-items-center gap-2">
        <button type="button" className="btn btn-sm btn-secondary" aria-pressed={choosingActions}
          onClick={() => setChoosingActions(!choosingActions)}>
          {choosingActions ? "Cancel" : "Actions"}
        </button>
        {choosingActions && <span role="status">Choose a block or the workspace.</span>}
      </div>
      <div ref={innerBlocklyDiv} className="flex-grow-1" style={{ minHeight: 0 }}
        onPointerDownCapture={(event) => {
          if (!choosingActions || event.button !== 0) return;
          // Keep Blockly from starting a drag or copying a flyout block on this gesture.
          event.stopPropagation();
          event.preventDefault();
        }}
        onClickCapture={(event) => {
          const workspace = workspaceRef.current;
          if (!choosingActions || !workspace) return;
          event.preventDefault();
          event.stopPropagation();
          const target = event.target as Element;
          const id = target.closest("g[data-id]")?.getAttribute("data-id");
          const block = id && (workspace.getBlockById(id) || workspace.getFlyout()?.getWorkspace().getBlockById(id));
          (block || workspace).showContextMenu(event.nativeEvent);
          setChoosingActions(false);
        }}
      />
    </div>
  );
});
