import { useEffect, useRef, useState } from 'react';
import { normalizeRedaction } from '../lib/redaction.js';
import { useI18n } from '../i18n/index.jsx';
import { AlertIcon } from './ui-icons.jsx';

const clamp01 = (value) => Math.min(1, Math.max(0, Number(value) || 0));

const StitchStage = ({
    canvasRef,
    isGenerating,
    error,
    output,
    previewMode,
    redactMode = false,
    onAddRedaction,
    onRetry
}) => {
    const { t } = useI18n();
    const showPreview = Boolean(output) && !error;
    const overlayActive = redactMode && showPreview;
    const stageRef = useRef(null);
    const dragRef = useRef(null);
    const [drag, setDrag] = useState(null);

    useEffect(() => {
        if (!overlayActive) return undefined;
        return () => {
            dragRef.current = null;
            setDrag(null);
        };
    }, [overlayActive]);

    const pointFor = (event, clampOutside = false) => {
        const image = canvasRef.current;
        const stage = stageRef.current;
        if (!image || !stage) return null;
        const imageBox = image.getBoundingClientRect();
        const stageBox = stage.getBoundingClientRect();
        const nx = (event.clientX - imageBox.left) / imageBox.width;
        const ny = (event.clientY - imageBox.top) / imageBox.height;
        if (!clampOutside && (nx < 0 || nx > 1 || ny < 0 || ny > 1)) return null;

        return {
            x: clamp01(nx),
            y: clamp01(ny),
            box: {
                left: imageBox.left - stageBox.left,
                top: imageBox.top - stageBox.top,
                width: imageBox.width,
                height: imageBox.height
            }
        };
    };

    const handlePointerDown = (event) => {
        if (!overlayActive || dragRef.current) return;
        const point = pointFor(event);
        if (!point) return;

        event.preventDefault();
        event.currentTarget.focus?.({ preventScroll: true });
        if (event.currentTarget.setPointerCapture) {
            event.currentTarget.setPointerCapture(event.pointerId);
        }
        dragRef.current = {
            pointerId: event.pointerId,
            box: point.box,
            startX: point.x,
            startY: point.y,
            lastX: point.x,
            lastY: point.y
        };
        setDrag({
            box: point.box,
            startX: point.x,
            startY: point.y,
            x: point.x,
            y: point.y
        });
    };

    const handlePointerMove = (event) => {
        const active = dragRef.current;
        if (!active || active.pointerId !== event.pointerId) return;
        const point = pointFor(event, true);
        if (!point) return;

        event.preventDefault();
        active.lastX = point.x;
        active.lastY = point.y;
        setDrag((previous) => (previous ? { ...previous, x: point.x, y: point.y } : previous));
    };

    const clearDrag = (event) => {
        const active = dragRef.current;
        if (!active || active.pointerId !== event.pointerId) return null;
        dragRef.current = null;

        if (event.currentTarget?.hasPointerCapture?.(active.pointerId)) {
            event.currentTarget.releasePointerCapture(active.pointerId);
        }

        setDrag(null);
        return active;
    };

    const handlePointerUp = (event) => {
        const active = clearDrag(event);
        if (!active) return;

        const rectangle = normalizeRedaction({
            x: Math.min(active.startX, active.lastX),
            y: Math.min(active.startY, active.lastY),
            width: Math.abs(active.lastX - active.startX),
            height: Math.abs(active.lastY - active.startY)
        });
        if (rectangle.width > 0.002 && rectangle.height > 0.002) {
            onAddRedaction?.(rectangle);
        }
    };

    const cancelDrag = (event) => {
        clearDrag(event);
    };

    const previewStyle = drag ? (() => {
        const x = Math.min(drag.startX, drag.x);
        const y = Math.min(drag.startY, drag.y);
        return {
            left: drag.box.left + x * drag.box.width,
            top: drag.box.top + y * drag.box.height,
            width: Math.abs(drag.x - drag.startX) * drag.box.width,
            height: Math.abs(drag.y - drag.startY) * drag.box.height
        };
    })() : null;

    return (
        <div className="stage" aria-busy={isGenerating} data-preview-mode={previewMode} ref={stageRef}>
            <div className="stage-ticks" aria-hidden="true">
                <span /><span /><span /><span />
            </div>

            {isGenerating && !showPreview && (
                <div className="stage-status">
                    <span className="stage-progress" aria-hidden="true"><span /></span>
                    <p>{t('stage.generating')}</p>
                </div>
            )}

            {isGenerating && showPreview && (
                <div className="stage-refreshing" role="status">
                    <span className="stage-progress" aria-hidden="true"><span /></span>
                    <span>{t('stage.refreshing')}</span>
                </div>
            )}

            {!isGenerating && error && (
                <div className="stage-error" role="alert">
                    <AlertIcon />
                    <p>{error}</p>
                    <button type="button" className="btn btn--secondary btn--sm" onClick={onRetry}>
                        {t('stage.retry')}
                    </button>
                </div>
            )}

            <canvas
                ref={canvasRef}
                hidden={!showPreview}
                role="img"
                aria-label={showPreview ? t('stage.alt', { width: output.width, height: output.height }) : undefined}
                className={showPreview ? 'result-image' : undefined}
            />

            {overlayActive && (
                <div
                    className="redaction-layer"
                    role="group"
                    aria-label={t('stage.maskAria')}
                    onPointerDown={handlePointerDown}
                    onPointerMove={handlePointerMove}
                    onPointerUp={handlePointerUp}
                    onPointerCancel={cancelDrag}
                    onLostPointerCapture={cancelDrag}
                >
                    {drag && previewStyle && (
                        <span className="redaction-drag" style={previewStyle} aria-hidden="true" />
                    )}
                </div>
            )}
        </div>
    );
};

export default StitchStage;
