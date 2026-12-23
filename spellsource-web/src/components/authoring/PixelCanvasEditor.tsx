import {sanitizeWorkshopErrorText} from "../../lib/authoring-error-display";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { InlineSpriteSheetSpec } from "../../lib/authoring-types";
import {
  apply1pxOutlineToRgba,
  buildUnityInlineSpriteSheetMetadata,
  compositeFrameToRgba,
  computeAutoDimetricFootPivot,
  computeDimetric2to1Diamond,
  createBlankAsepriteDocument,
  packFramesToSpriteSheetRgba,
  readAsepriteDocument,
  setDocumentFootPivot,
  slicePivotToUnity50Ppu,
  writeAsepriteDocument,
  type AsePaletteColor,
  type AsepriteDocument,
} from "../../lib/aseprite-codec";

export type PixelTool = "pencil" | "eraser" | "fill" | "eyedropper" | "lasso" | "pivot";

export interface PixelSelectionPayload {
  rect: { x: number; y: number; width: number; height: number };
  cropDataUrl: string;
  frameIndex: number;
  layerName: string;
}

export interface PixelCanvasEditorProps {
  initialDocument?: AsepriteDocument;
  assignedArtHash?: string;
  cardName?: string;
  initialShowDimetricGuide?: boolean;
  onDocumentChange?: (doc: AsepriteDocument) => void;
  onSendSelectionToChat?: (selection: PixelSelectionPayload) => void;
  onAssignCardArtPng?: (pngDataUrl: string, asepriteBytes: Uint8Array) => void;
  onExportUnitySpriteSheet?: (spec: InlineSpriteSheetSpec) => void;
}

function rgbaToHex(c: AsePaletteColor): string {
  const hex = (n: number) => Math.max(0, Math.min(255, n)).toString(16).padStart(2, "0");
  return `#${hex(c.r)}${hex(c.g)}${hex(c.b)}`;
}

function hexToRgba(hex: string): AsePaletteColor {
  const clean = hex.replace(/^#/, "");
  if (clean.length === 6) {
    return {
      r: parseInt(clean.slice(0, 2), 16) || 0,
      g: parseInt(clean.slice(2, 4), 16) || 0,
      b: parseInt(clean.slice(4, 6), 16) || 0,
      a: 255,
    };
  }
  return { r: 0x21, g: 0x21, b: 0x5c, a: 255 };
}

function rgbaBufferToPngDataUrl(rgba: Uint8Array, width: number, height: number): string {
  const offscreen = document.createElement("canvas");
  offscreen.width = width;
  offscreen.height = height;
  const ctx = offscreen.getContext("2d");
  if (!ctx) return "";
  const imgData = ctx.createImageData(width, height);
  imgData.data.set(rgba);
  ctx.putImageData(imgData, 0, 0);
  return offscreen.toDataURL("image/png");
}

const EditorCanvas: React.FC<PixelCanvasEditorProps> = ({
  initialDocument,
  cardName = "card_sprite",
  initialShowDimetricGuide = false,
  onDocumentChange,
  onSendSelectionToChat,
  onAssignCardArtPng,
  onExportUnitySpriteSheet,
}) => {
  const [doc, setDoc] = useState<AsepriteDocument>(() =>
    initialDocument ?? createBlankAsepriteDocument({ width: 64, height: 64, withFootPivotSlice: true })
  );
  const [activeFrameIdx, setActiveFrameIdx] = useState(0);
  const [activeLayerIdx, setActiveLayerIdx] = useState(0);
  const [tool, setTool] = useState<PixelTool>("pencil");
  const [activeColor, setActiveColor] = useState<AsePaletteColor>({
    r: 0x21,
    g: 0x21,
    b: 0x5c,
    a: 255,
  });
  const [zoom, setZoom] = useState(6);
  const [onionSkin, setOnionSkin] = useState(true);
  const [showGrid, _setShowGrid] = useState(true);
  const [showPivotCrosshair, setShowPivotCrosshair] = useState(true);
  const [showDimetricGuide, setShowDimetricGuide] = useState(initialShowDimetricGuide);
  const [isPlaying, setIsPlaying] = useState(false);
  const [selectionRect, setSelectionRect] = useState<{
    x: number;
    y: number;
    width: number;
    height: number;
  } | null>(null);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const isPointerDownRef = useRef(false);
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!isPlaying || doc.frames.length <= 1) return;
    const duration = doc.frames[activeFrameIdx]?.durationMs || 100;
    const timer = setTimeout(() => {
      setActiveFrameIdx((prev) => (prev + 1) % doc.frames.length);
    }, duration);
    return () => clearTimeout(timer);
  }, [isPlaying, activeFrameIdx, doc.frames]);

  const currentComposite = useMemo(
    () => compositeFrameToRgba(doc, Math.min(activeFrameIdx, doc.frames.length - 1)),
    [doc, activeFrameIdx]
  );

  const prevComposite = useMemo(
    () =>
      onionSkin && activeFrameIdx > 0
        ? compositeFrameToRgba(doc, activeFrameIdx - 1)
        : null,
    [doc, activeFrameIdx, onionSkin]
  );

  const activePivotKey = doc.slices[0]?.keys[0];
  const unityPivotInfo = useMemo(
    () => (activePivotKey ? slicePivotToUnity50Ppu(activePivotKey) : null),
    [activePivotKey]
  );

  useEffect(() => {
    onDocumentChange?.(doc);
  }, [doc, onDocumentChange]);

  // Render magnified pixel canvas + checkerboard + onion skin + grid + 50 PPU pivot + lasso
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext("2d");
    } catch {
      ctx = null;
    }
    if (!ctx) return;

    const dispW = doc.width * zoom;
    const dispH = doc.height * zoom;
    canvas.width = dispW;
    canvas.height = dispH;
    ctx.imageSmoothingEnabled = false;

    // 1. Transparency checkerboard
    for (let y = 0; y < doc.height; y++) {
      for (let x = 0; x < doc.width; x++) {
        ctx.fillStyle = (x + y) % 2 === 0 ? "#1a1d2e" : "#23273d";
        ctx.fillRect(x * zoom, y * zoom, zoom, zoom);
      }
    }

    // 2. Onion skin (previous frame at 30% alpha)
    if (prevComposite) {
      for (let y = 0; y < doc.height; y++) {
        for (let x = 0; x < doc.width; x++) {
          const off = (y * doc.width + x) * 4;
          const a = prevComposite[off + 3];
          if (a > 0) {
            ctx.fillStyle = `rgba(${prevComposite[off]}, ${prevComposite[off + 1]}, ${
              prevComposite[off + 2]
            }, ${(a / 255) * 0.28})`;
            ctx.fillRect(x * zoom, y * zoom, zoom, zoom);
          }
        }
      }
    }

    // 3. Current frame composite pixels
    for (let y = 0; y < doc.height; y++) {
      for (let x = 0; x < doc.width; x++) {
        const off = (y * doc.width + x) * 4;
        const a = currentComposite[off + 3];
        if (a > 0) {
          ctx.fillStyle = `rgba(${currentComposite[off]}, ${currentComposite[off + 1]}, ${
            currentComposite[off + 2]
          }, ${a / 255})`;
          ctx.fillRect(x * zoom, y * zoom, zoom, zoom);
        }
      }
    }

    // 4. Pixel grid
    if (showGrid && zoom >= 4) {
      ctx.strokeStyle = "rgba(255, 255, 255, 0.08)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = 0; x <= doc.width; x++) {
        ctx.moveTo(x * zoom + 0.5, 0);
        ctx.lineTo(x * zoom + 0.5, dispH);
      }
      for (let y = 0; y <= doc.height; y++) {
        ctx.moveTo(0, y * zoom + 0.5);
        ctx.lineTo(dispW, y * zoom + 0.5);
      }
      ctx.stroke();
    }

    // 5. Non-destructive 2:1 Dimetric Tile Guide (`width x width/2` diamond centered on foot pivot)
    const resolvedPivotPx =
      activePivotKey?.pivot !== undefined
        ? (activePivotKey.x + activePivotKey.pivot.x) * zoom + zoom / 2
        : Math.floor(doc.width / 2) * zoom + zoom / 2;
    const resolvedPivotPy =
      activePivotKey?.pivot !== undefined
        ? (activePivotKey.y + activePivotKey.pivot.y) * zoom + zoom / 2
        : (doc.height - 1) * zoom + zoom / 2;

    if (showDimetricGuide) {
      const diamond = computeDimetric2to1Diamond(
        resolvedPivotPx,
        resolvedPivotPy,
        doc.width * zoom
      );
      ctx.save();
      ctx.fillStyle = "rgba(0, 245, 212, 0.09)";
      ctx.strokeStyle = "rgba(0, 245, 212, 0.72)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(diamond.top.x, diamond.top.y);
      ctx.lineTo(diamond.right.x, diamond.right.y);
      ctx.lineTo(diamond.bottom.x, diamond.bottom.y);
      ctx.lineTo(diamond.left.x, diamond.left.y);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Subtle 2:1 ground center cross-axes through foot pivot
      ctx.strokeStyle = "rgba(0, 245, 212, 0.35)";
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(diamond.left.x, diamond.left.y);
      ctx.lineTo(diamond.right.x, diamond.right.y);
      ctx.moveTo(diamond.top.x, diamond.top.y);
      ctx.lineTo(diamond.bottom.x, diamond.bottom.y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    // 6. 50 PPU Slice Foot-Pivot Crosshair
    if ((showPivotCrosshair || tool === "pivot") && activePivotKey?.pivot) {
      const px = resolvedPivotPx;
      const py = resolvedPivotPy;
      ctx.strokeStyle = "#00f5d4";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(px - 10, py);
      ctx.lineTo(px + 10, py);
      ctx.moveTo(px, py - 10);
      ctx.lineTo(px, py + 10);
      ctx.stroke();
      ctx.strokeRect(px - 3, py - 3, 6, 6);
    }

    // 7. Lasso / Rectangular Region Selection
    if (selectionRect) {
      ctx.strokeStyle = "#fab982";
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(
        selectionRect.x * zoom,
        selectionRect.y * zoom,
        selectionRect.width * zoom,
        selectionRect.height * zoom
      );
      ctx.setLineDash([]);
    }
  }, [
    doc.width,
    doc.height,
    zoom,
    currentComposite,
    prevComposite,
    showGrid,
    showPivotCrosshair,
    showDimetricGuide,
    tool,
    activePivotKey,
    selectionRect,
  ]);

  const getPixelCoords = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(doc.width - 1, Math.floor((e.clientX - rect.left) / zoom)));
    const y = Math.max(0, Math.min(doc.height - 1, Math.floor((e.clientY - rect.top) / zoom)));
    return { x, y };
  };

  const mutateActiveCel = useCallback(
    (mutator: (rgba: Uint8Array, width: number, height: number) => Uint8Array) => {
      setDoc((prev) => {
        const layer = prev.layers[activeLayerIdx];
        if (!layer || layer.isGroup) return prev;
        const frames = [...prev.frames];
        const frame = { ...frames[activeFrameIdx], cels: [...frames[activeFrameIdx].cels] };
        let celIdx = frame.cels.findIndex((c) => c.layerIndex === activeLayerIdx);

        if (celIdx < 0) {
          frame.cels.push({
            layerIndex: activeLayerIdx,
            x: 0,
            y: 0,
            width: prev.width,
            height: prev.height,
            opacity: 255,
            rgba: new Uint8Array(prev.width * prev.height * 4),
          });
          celIdx = frame.cels.length - 1;
        }

        const targetCel = frame.cels[celIdx];
        // Normalize cel onto full canvas bounds if offset/cropped
        let fullRgba: Uint8Array;
        if (
          targetCel.x === 0 &&
          targetCel.y === 0 &&
          targetCel.width === prev.width &&
          targetCel.height === prev.height
        ) {
          fullRgba = new Uint8Array(targetCel.rgba);
        } else {
          fullRgba = new Uint8Array(prev.width * prev.height * 4);
          for (let cy = 0; cy < targetCel.height; cy++) {
            const dy = targetCel.y + cy;
            if (dy < 0 || dy >= prev.height) continue;
            for (let cx = 0; cx < targetCel.width; cx++) {
              const dx = targetCel.x + cx;
              if (dx < 0 || dx >= prev.width) continue;
              const s = (cy * targetCel.width + cx) * 4;
              const d = (dy * prev.width + dx) * 4;
              fullRgba.set(targetCel.rgba.subarray(s, s + 4), d);
            }
          }
        }

        const nextRgba = mutator(fullRgba, prev.width, prev.height);
        frame.cels[celIdx] = {
          ...targetCel,
          x: 0,
          y: 0,
          width: prev.width,
          height: prev.height,
          linkedFrame: undefined,
          rgba: nextRgba,
        };
        frames[activeFrameIdx] = frame;
        return { ...prev, frames };
      });
    },
    [activeFrameIdx, activeLayerIdx]
  );

  const applyDrawAt = (px: number, py: number, currentTool: PixelTool) => {
    if (currentTool === "pivot") {
      setShowPivotCrosshair(true);
      setDoc((prev) => setDocumentFootPivot(prev, px, py));
      return;
    }

    if (currentTool === "eyedropper") {
      const off = (py * doc.width + px) * 4;
      if (currentComposite[off + 3] > 0) {
        setActiveColor({
          r: currentComposite[off],
          g: currentComposite[off + 1],
          b: currentComposite[off + 2],
          a: currentComposite[off + 3],
        });
      }
      setTool("pencil");
      return;
    }

    if (currentTool === "pencil" || currentTool === "eraser") {
      mutateActiveCel((rgba, w) => {
        const off = (py * w + px) * 4;
        if (currentTool === "eraser") {
          rgba[off] = 0;
          rgba[off + 1] = 0;
          rgba[off + 2] = 0;
          rgba[off + 3] = 0;
        } else {
          rgba[off] = activeColor.r;
          rgba[off + 1] = activeColor.g;
          rgba[off + 2] = activeColor.b;
          rgba[off + 3] = activeColor.a;
        }
        return rgba;
      });
      return;
    }

    if (currentTool === "fill") {
      mutateActiveCel((rgba, w, h) => {
        const startOff = (py * w + px) * 4;
        const tr = rgba[startOff];
        const tg = rgba[startOff + 1];
        const tb = rgba[startOff + 2];
        const ta = rgba[startOff + 3];
        if (
          tr === activeColor.r &&
          tg === activeColor.g &&
          tb === activeColor.b &&
          ta === activeColor.a
        ) {
          return rgba;
        }
        const visited = new Uint8Array(w * h);
        const queue: [number, number][] = [[px, py]];
        visited[py * w + px] = 1;
        while (queue.length > 0) {
          const [cx, cy] = queue.pop()!;
          const off = (cy * w + cx) * 4;
          rgba[off] = activeColor.r;
          rgba[off + 1] = activeColor.g;
          rgba[off + 2] = activeColor.b;
          rgba[off + 3] = activeColor.a;
          for (const [dx, dy] of [
            [1, 0],
            [-1, 0],
            [0, 1],
            [0, -1],
          ]) {
            const nx = cx + dx;
            const ny = cy + dy;
            if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
            const idx = ny * w + nx;
            if (visited[idx]) continue;
            const nOff = idx * 4;
            if (
              rgba[nOff] === tr &&
              rgba[nOff + 1] === tg &&
              rgba[nOff + 2] === tb &&
              rgba[nOff + 3] === ta
            ) {
              visited[idx] = 1;
              queue.push([nx, ny]);
            }
          }
        }
        return rgba;
      });
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic touch/pointer events may not register an active hardware pointer ID
    }
    isPointerDownRef.current = true;
    const coords = getPixelCoords(e);
    if (tool === "lasso") {
      dragStartRef.current = coords;
      setSelectionRect({ x: coords.x, y: coords.y, width: 1, height: 1 });
    } else {
      applyDrawAt(coords.x, coords.y, tool);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isPointerDownRef.current) return;
    const coords = getPixelCoords(e);
    if (tool === "lasso" && dragStartRef.current) {
      const minX = Math.min(dragStartRef.current.x, coords.x);
      const minY = Math.min(dragStartRef.current.y, coords.y);
      const maxX = Math.max(dragStartRef.current.x, coords.x);
      const maxY = Math.max(dragStartRef.current.y, coords.y);
      setSelectionRect({
        x: minX,
        y: minY,
        width: maxX - minX + 1,
        height: maxY - minY + 1,
      });
    } else if (tool === "pencil" || tool === "eraser" || tool === "pivot") {
      applyDrawAt(coords.x, coords.y, tool);
    }
  };

  const handlePointerUp = () => {
    isPointerDownRef.current = false;
    dragStartRef.current = null;
  };

  const handleOutlineHelper = () => {
    mutateActiveCel((rgba, w, h) => apply1pxOutlineToRgba(rgba, w, h));
  };

  const handleAutoDimetricFootPivot = () => {
    const autoPivot = computeAutoDimetricFootPivot(currentComposite, doc.width, doc.height);
    setShowPivotCrosshair(true);
    setDoc((prev) => setDocumentFootPivot(prev, autoPivot.pivotX, autoPivot.pivotY));
  };

  const handleSendSelectionToChat = () => {
    if (!selectionRect || !onSendSelectionToChat) return;
    const { x, y, width, height } = selectionRect;
    const cropped = new Uint8Array(width * height * 4);
    for (let ry = 0; ry < height; ry++) {
      for (let rx = 0; rx < width; rx++) {
        const s = ((y + ry) * doc.width + (x + rx)) * 4;
        const d = (ry * width + rx) * 4;
        cropped.set(currentComposite.subarray(s, s + 4), d);
      }
    }
    const cropDataUrl = rgbaBufferToPngDataUrl(cropped, width, height);
    onSendSelectionToChat({
      rect: selectionRect,
      cropDataUrl,
      frameIndex: activeFrameIdx,
      layerName: doc.layers[activeLayerIdx]?.name ?? "Base",
    });
  };

  const handleDownloadAseprite = () => {
    const bytes = writeAsepriteDocument(doc);
    const blob = new Blob([bytes.buffer as ArrayBuffer], { type: "application/octet-stream" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${cardName || "sprite"}.aseprite`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleUploadAseprite = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const buf = await file.arrayBuffer();
    const parsed = readAsepriteDocument(new Uint8Array(buf));
    setDoc(parsed);
    setActiveFrameIdx(0);
    const firstImageLayer = parsed.layers.findIndex((l) => !l.isGroup);
    setActiveLayerIdx(firstImageLayer >= 0 ? firstImageLayer : 0);
  };

  const handleDownload1xPng = () => {
    const dataUrl = rgbaBufferToPngDataUrl(currentComposite, doc.width, doc.height);
    const a = document.createElement("a");
    a.href = dataUrl;
    a.download = `${cardName || "sprite"}_1x.png`;
    a.click();
  };

  const handleAssignToCard = () => {
    if (!onAssignCardArtPng) return;
    const dataUrl = rgbaBufferToPngDataUrl(currentComposite, doc.width, doc.height);
    const aseBytes = writeAsepriteDocument(doc);
    onAssignCardArtPng(dataUrl, aseBytes);
  };

  const handleExportUnitySheet = () => {
    const packed = packFramesToSpriteSheetRgba(doc);
    const dataUrl = rgbaBufferToPngDataUrl(packed.rgba, packed.sheetWidth, packed.sheetHeight);
    const base64Png = dataUrl.replace(/^data:image\/png;base64,/, "");
    const spec = buildUnityInlineSpriteSheetMetadata(doc, base64Png, `${cardName}_sheet`);
    onExportUnitySpriteSheet?.(spec);
  };

  const updatePivot = (axis: "x" | "y", val: number) => {
    setDoc((prev) => {
      const currentKey = prev.slices[0]?.keys[0];
      const nextX =
        axis === "x"
          ? val
          : (currentKey ? currentKey.x + (currentKey.pivot?.x ?? Math.floor(prev.width / 2)) : Math.floor(prev.width / 2));
      const nextY =
        axis === "y"
          ? val
          : (currentKey ? currentKey.y + (currentKey.pivot?.y ?? prev.height - 1) : prev.height - 1);
      return setDocumentFootPivot(prev, nextX, nextY);
    });
  };

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 10,
        background: "#131524",
        color: "#e9ecf8",
        padding: 12,
        borderRadius: 8,
        border: "1px solid #2c3152",
      }}
    >
      {/* Top Toolbar */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
        {(
          [
            ["pencil", "Pencil"],
            ["eraser", "Eraser"],
            ["fill", "Flood Fill"],
            ["eyedropper", "Eyedropper"],
            ["lasso", "Region Lasso"],
            ["pivot", "Pivot"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            data-testid={`pixel-tool-${id}`}
            onClick={() => {
              setTool(id);
              if (id === "pivot") setShowPivotCrosshair(true);
            }}
            style={{
              padding: "4px 10px",
              borderRadius: 5,
              border: tool === id ? "1px solid #fab982" : "1px solid #353b63",
              background: tool === id ? "#2a2344" : "#1c2036",
              color: "#fff",
              fontSize: 12,
              cursor: "pointer",
            }}
          >
            {label}
          </button>
        ))}

        <button
          type="button"
          data-testid="auto-dimetric-foot-pivot-btn"
          onClick={handleAutoDimetricFootPivot}
          title="Snap 0x2022 50 PPU slice pivot to bottom-center opaque foot silhouette"
          style={{
            padding: "4px 10px",
            borderRadius: 5,
            border: "1px solid #00f5d4",
            background: "#133a3a",
            color: "#b7fff3",
            fontSize: 12,
            cursor: "pointer",
          }}
        >
          Auto 2:1 Foot Pivot
        </button>

        <button
          type="button"
          onClick={handleOutlineHelper}
          title="Add crisp 1px #21215c perimeter outline"
          style={{
            padding: "4px 10px",
            borderRadius: 5,
            border: "1px solid #4e5694",
            background: "#21215c",
            color: "#fff",
            fontSize: 12,
            cursor: "pointer",
          }}
        >
          1px #21215c Outline
        </button>

        <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 12 }}>
          <input
            type="color"
            value={rgbaToHex(activeColor)}
            onChange={(e) => setActiveColor(hexToRgba(e.target.value))}
          />
          <span>{rgbaToHex(activeColor)}</span>
        </label>

        <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 12 }}>
          <input
            type="checkbox"
            checked={onionSkin}
            onChange={(e) => setOnionSkin(e.target.checked)}
          />
          Onion Skin
        </label>

        <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 12 }}>
          <input
            type="checkbox"
            checked={showPivotCrosshair}
            onChange={(e) => setShowPivotCrosshair(e.target.checked)}
          />
          50 PPU Pivot
        </label>

        <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 12 }}>
          <input
            type="checkbox"
            data-testid="dimetric-tile-guide-checkbox"
            checked={showDimetricGuide}
            onChange={(e) => setShowDimetricGuide(e.target.checked)}
          />
          2:1 Dimetric Tile Guide
        </label>

        <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 12 }}>
          Zoom:
          <input
            type="range"
            min={2}
            max={12}
            value={zoom}
            onChange={(e) => setZoom(Number(e.target.value))}
          />
          {zoom}x
        </label>

        {selectionRect && onSendSelectionToChat && (
          <button
            type="button"
            onClick={handleSendSelectionToChat}
            style={{
              padding: "4px 10px",
              borderRadius: 5,
              border: "1px solid #fab982",
              background: "#6b3e26",
              color: "#fff",
              fontSize: 12,
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            Send Selection ({selectionRect.width}x{selectionRect.height}) to Chat
          </button>
        )}
      </div>

      {/* Palette Swatches */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 4, alignItems: "center" }}>
        {doc.palette.slice(0, 24).map((sw, idx) => (
          <button
            key={idx}
            type="button"
            title={sw.name || rgbaToHex(sw)}
            onClick={() => {
              if (sw.a === 0) {
                setTool("eraser");
              } else {
                setActiveColor(sw);
                if (tool === "eraser") setTool("pencil");
              }
            }}
            style={{
              width: 20,
              height: 20,
              borderRadius: 3,
              border:
                rgbaToHex(sw) === rgbaToHex(activeColor) && sw.a > 0
                  ? "2px solid #fab982"
                  : "1px solid #3d436e",
              background:
                sw.a === 0
                  ? "repeating-conic-gradient(#333 0% 25%, #666 0% 50%) 50% / 8px 8px"
                  : `rgba(${sw.r}, ${sw.g}, ${sw.b}, ${sw.a / 255})`,
              cursor: "pointer",
            }}
          />
        ))}
      </div>

      {/* Main Split: Canvas + Layer/Slice Inspector */}
      <div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
        <div
          style={{
            overflow: "auto",
            maxHeight: 460,
            padding: 8,
            background: "#0d0f1a",
            borderRadius: 6,
            border: "1px solid #262b47",
          }}
        >
          <canvas
            ref={canvasRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            style={{
              imageRendering: "pixelated",
              cursor: "crosshair",
              touchAction: "none",
              display: "block",
            }}
          />
        </div>

        {/* Layers, Nested Groups & 50 PPU Pivot Controls */}
        <div style={{ flex: "1 1 220px", display: "flex", flexDirection: "column", gap: 10 }}>
          <div
            style={{
              background: "#191c30",
              padding: 8,
              borderRadius: 6,
              border: "1px solid #2b3052",
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                marginBottom: 6,
              }}
            >
              <strong style={{ fontSize: 12 }}>Layers & Groups (0x2004)</strong>
              <div style={{ display: "flex", gap: 4 }}>
                <button
                  type="button"
                  data-testid="add-layer-btn"
                  onClick={() => {
                    const nextIdx = doc.layers.length;
                    setDoc((prev) => ({
                      ...prev,
                      layers: [
                        ...prev.layers,
                        {
                          name: `Layer ${prev.layers.length + 1}`,
                          visible: true,
                          editable: true,
                          isGroup: false,
                          layerType: 0,
                          flags: 3,
                          childLevel: prev.layers[activeLayerIdx]?.isGroup
                            ? (prev.layers[activeLayerIdx].childLevel ?? 0) + 1
                            : prev.layers[activeLayerIdx]?.childLevel ?? 0,
                          blendMode: 0,
                          opacity: 255,
                        },
                      ],
                    }));
                    setActiveLayerIdx(nextIdx);
                  }}
                  style={{ fontSize: 11, padding: "2px 6px" }}
                >
                  + Layer
                </button>
                <button
                  type="button"
                  data-testid="add-group-btn"
                  onClick={() => {
                    const nextIdx = doc.layers.length;
                    setDoc((prev) => ({
                      ...prev,
                      layers: [
                        ...prev.layers,
                        {
                          name: `Group ${prev.layers.length + 1}`,
                          visible: true,
                          editable: true,
                          isGroup: true,
                          layerType: 1,
                          flags: 3,
                          childLevel: prev.layers[activeLayerIdx]?.isGroup
                            ? (prev.layers[activeLayerIdx].childLevel ?? 0) + 1
                            : 0,
                          blendMode: 0,
                          opacity: 255,
                        },
                      ],
                    }));
                    setActiveLayerIdx(nextIdx);
                  }}
                  style={{ fontSize: 11, padding: "2px 6px" }}
                >
                  + Group
                </button>
              </div>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 150, overflowY: "auto" }}>
              {doc.layers.map((layer, idx) => (
                <div
                  key={`${layer.name}-${idx}`}
                  onClick={() => setActiveLayerIdx(idx)}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    padding: "3px 6px",
                    paddingLeft: 6 + layer.childLevel * 14,
                    borderRadius: 4,
                    background: idx === activeLayerIdx ? "#2c335c" : "transparent",
                    cursor: "pointer",
                    fontSize: 12,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={layer.visible}
                    onChange={(e) => {
                      e.stopPropagation();
                      setDoc((prev) => {
                        const layers = [...prev.layers];
                        layers[idx] = { ...layers[idx], visible: e.target.checked };
                        return { ...prev, layers };
                      });
                    }}
                  />
                  <span>
                    {layer.isGroup ? `📁 ${layer.name}` : layer.name}
                    {layer.childLevel > 0 ? ` (L${layer.childLevel})` : ""}
                  </span>
                  <div style={{ display: "flex", gap: 2, marginLeft: "auto", alignItems: "center" }}>
                    <button
                      type="button"
                      title="Outdent childLevel"
                      onClick={(e) => {
                        e.stopPropagation();
                        setDoc((prev) => {
                          const layers = [...prev.layers];
                          layers[idx] = {
                            ...layers[idx],
                            childLevel: Math.max(0, (layers[idx].childLevel ?? 0) - 1),
                          };
                          return { ...prev, layers };
                        });
                      }}
                      style={{ fontSize: 10, padding: "0 4px" }}
                    >
                      &lt;
                    </button>
                    <button
                      type="button"
                      title="Indent childLevel"
                      onClick={(e) => {
                        e.stopPropagation();
                        setDoc((prev) => {
                          const layers = [...prev.layers];
                          layers[idx] = {
                            ...layers[idx],
                            childLevel: Math.min(8, (layers[idx].childLevel ?? 0) + 1),
                          };
                          return { ...prev, layers };
                        });
                      }}
                      style={{ fontSize: 10, padding: "0 4px" }}
                    >
                      &gt;
                    </button>
                    {!layer.isGroup && (
                      <input
                        type="range"
                        min={0}
                        max={255}
                        value={layer.opacity}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => {
                          const opacity = Number(e.target.value);
                          setDoc((prev) => {
                            const layers = [...prev.layers];
                            layers[idx] = { ...layers[idx], opacity };
                            return { ...prev, layers };
                          });
                        }}
                        style={{ width: 52 }}
                      />
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* 50 PPU Slice Pivot Box */}
          <div
            style={{
              background: "#191c30",
              padding: 8,
              borderRadius: 6,
              border: "1px solid #2b3052",
              fontSize: 12,
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong>0x2022 Slice Pivot (50 PPU)</strong>
              <button
                type="button"
                onClick={handleAutoDimetricFootPivot}
                style={{ fontSize: 11, padding: "2px 6px" }}
              >
                Snap Foot Pivot
              </button>
            </div>
            <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
              <label>
                Pivot X:
                <input
                  type="number"
                  data-testid="pivot-x-input"
                  value={activePivotKey?.pivot?.x ?? Math.floor(doc.width / 2)}
                  onChange={(e) => updatePivot("x", Number(e.target.value))}
                  style={{ width: 54, marginLeft: 4 }}
                />
              </label>
              <label>
                Pivot Y:
                <input
                  type="number"
                  data-testid="pivot-y-input"
                  value={activePivotKey?.pivot?.y ?? doc.height - 1}
                  onChange={(e) => updatePivot("y", Number(e.target.value))}
                  style={{ width: 54, marginLeft: 4 }}
                />
              </label>
            </div>
            {unityPivotInfo && (
              <div
                data-testid="unity-50ppu-readout"
                style={{ marginTop: 4, opacity: 0.88, fontSize: 11, lineHeight: 1.4 }}
              >
                <div>
                  Unity Normalized Pivot: ({unityPivotInfo.normalizedPivot.x.toFixed(2)},{" "}
                  {unityPivotInfo.normalizedPivot.y.toFixed(2)}) @ 50 PPU
                </div>
                <div style={{ color: "#00f5d4" }}>
                  World Offset (50 PPU): ({unityPivotInfo.worldOffsetUnits.x.toFixed(2)}u,{" "}
                  {unityPivotInfo.worldOffsetUnits.y.toFixed(2)}u)
                </div>
              </div>
            )}
          </div>

          {/* File Import / Export Actions */}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            <button type="button" onClick={handleDownloadAseprite} style={{ fontSize: 12 }}>
              Download .aseprite
            </button>
            <label
              style={{
                fontSize: 12,
                padding: "3px 8px",
                background: "#262b47",
                borderRadius: 4,
                cursor: "pointer",
              }}
            >
              Load .ase / .aseprite
              <input
                type="file"
                accept=".ase,.aseprite"
                onChange={handleUploadAseprite}
                style={{ display: "none" }}
              />
            </label>
            <button type="button" onClick={handleDownload1xPng} style={{ fontSize: 12 }}>
              Export 1x PNG
            </button>
            {onExportUnitySpriteSheet && (
              <button type="button" onClick={handleExportUnitySheet} style={{ fontSize: 12 }}>
                Export Unity 50-PPU Sheet
              </button>
            )}
            {onAssignCardArtPng && (
              <button
                type="button"
                onClick={handleAssignToCard}
                style={{
                  fontSize: 12,
                  background: "#2a6f4e",
                  color: "#fff",
                  border: "1px solid #48a97b",
                  borderRadius: 4,
                  padding: "3px 10px",
                }}
              >
                Assign to Active Card
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Frame Timeline & 0x2018 Tags */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
          background: "#191c30",
          padding: 8,
          borderRadius: 6,
          border: "1px solid #2b3052",
        }}
      >
        <button
          type="button"
          onClick={() => setIsPlaying((p) => !p)}
          style={{ fontSize: 12, padding: "2px 10px" }}
        >
          {isPlaying ? "Pause" : "Play"}
        </button>

        {doc.frames.map((fr, idx) => (
          <button
            key={idx}
            type="button"
            onClick={() => setActiveFrameIdx(idx)}
            style={{
              fontSize: 12,
              padding: "3px 8px",
              borderRadius: 4,
              border: idx === activeFrameIdx ? "1px solid #fab982" : "1px solid #353b63",
              background: idx === activeFrameIdx ? "#2f2648" : "#131524",
              color: "#fff",
            }}
          >
            F{idx + 1} ({fr.durationMs}ms)
          </button>
        ))}

        <button
          type="button"
          onClick={() => {
            setDoc((prev) => {
              const current = prev.frames[activeFrameIdx];
              const clonedCels = current.cels.map((c) => ({
                ...c,
                rgba: new Uint8Array(c.rgba),
              }));
              const nextFrames = [...prev.frames, { durationMs: current.durationMs, cels: clonedCels }];
              const nextTags = prev.tags.map((t, i) =>
                i === 0 ? { ...t, to: nextFrames.length - 1 } : t
              );
              return { ...prev, frames: nextFrames, tags: nextTags };
            });
            setActiveFrameIdx(doc.frames.length);
          }}
          style={{ fontSize: 12 }}
        >
          + Duplicate Frame
        </button>

        <span style={{ marginLeft: "auto", fontSize: 11, opacity: 0.85 }}>
          Tags (0x2018):{" "}
          {doc.tags.map((t) => `${t.name} [${t.from + 1}..${t.to + 1}] (${t.loopDirection})`).join(", ") ||
            "None"}
        </span>
      </div>
    </div>
  );
};

export const PixelCanvasEditor: React.FC<PixelCanvasEditorProps> = (props) => {
  const hash = props.initialDocument ? undefined : props.assignedArtHash;
  const [loaded, setLoaded] = useState<{hash: string; document?: AsepriteDocument; error?: string}>();
  useEffect(() => {
    if (!hash) return;
    const image = new Image();
    const fail = () => setLoaded({hash, error: "Could not open the assigned sprite."});
    image.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const ctx = canvas.getContext("2d");
        if (!ctx) return fail();
        ctx.drawImage(image, 0, 0);
        const doc = createBlankAsepriteDocument({width: canvas.width, height: canvas.height});
        doc.frames[0].cels[0].rgba.set(ctx.getImageData(0, 0, canvas.width, canvas.height).data);
        setLoaded({hash, document: doc});
      } catch { fail(); }
    };
    image.onerror = fail;
    image.src = `/art/${hash}.png`;
    return () => { image.onload = null; image.onerror = null; };
  }, [hash]);
  if (hash && loaded?.hash !== hash) return <p role="status">Loading assigned sprite…</p>;
  if (hash && loaded?.error) return <p role="alert">{sanitizeWorkshopErrorText(loaded.error)}</p>;
  return <EditorCanvas key={hash} {...props} initialDocument={props.initialDocument ?? (hash ? loaded?.document : undefined)} />;
};

export default PixelCanvasEditor;
