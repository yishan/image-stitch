import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { GRID_PRESET_IDS, createStitchPlan } from '../lib/stitchLayout.js';
import {
    DEFAULT_EXPORT_SETTINGS,
    DEFAULT_OUTPUT_LIMITS,
    SAFE_CANVAS_AREA,
    canvasToBlob,
    clearRenderCache,
    getExportDimensions,
    getExportFormat,
    getExportSupport,
    getSafeMaxPixels,
    loadImagesForRender,
    pruneRenderCache,
    renderStitch
} from '../lib/stitchRenderer.js';
import { isEditableTarget } from '../lib/keyboard.js';
import { canvasToPdfBlob, getSliceRanges, sliceCanvasToBlobs, sliceFilename } from '../lib/exportSlices.js';
import { DEFAULT_REDACTION_COLOR, applyRedactions } from '../lib/redaction.js';
import { useI18n } from '../i18n/index.jsx';
import { ChevronIcon, CheckIcon, DownloadIcon } from './ui-icons.jsx';
import StitchSettings from './StitchSettings.jsx';
import StitchStage from './StitchStage.jsx';
import './StitchCanvas.css';

const DIRECTIONS = ['horizontal', 'vertical', 'collage'];
const SIZE_ENCODE_DELAY_MS = 500;

const changesSettings = (current, patch) => (
    Object.entries(patch).some(([key, value]) => !Object.is(current[key], value))
);

const formatBytes = (bytes) => {
    if (!Number.isFinite(bytes) || bytes <= 0) return '';
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
};

const downloadStamp = () => {
    const now = new Date();
    const pad = (value) => String(value).padStart(2, '0');
    return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
};

const StitchCanvas = ({
    images, settings, redactions, onRedactionsChange, onSettingsChange, onResetSettings, sessionStatus, onClearSession
}) => {
    const { t } = useI18n();
    const canvasRef = useRef(null);
    const generationRef = useRef(0);
    const currentGetBlobRef = useRef(null);
    const exportInFlightRef = useRef(false);
    const copyTimerRef = useRef(null);
    const advancedRef = useRef(null);
    const [sourceImages, setSourceImages] = useState(null);
    const [isSettingsOpen, setIsSettingsOpen] = useState(false);
    const [isGenerating, setIsGenerating] = useState(false);
    const [isExporting, setIsExporting] = useState(false);
    const [rendered, setRendered] = useState(null);
    const [encodedSize, setEncodedSize] = useState(null);
    const [error, setError] = useState('');
    const [actionMessage, setActionMessage] = useState(null);
    const actionMessageText = actionMessage ? t(actionMessage.key, actionMessage.params) : '';
    const [isCopied, setIsCopied] = useState(false);
    const [retryKey, setRetryKey] = useState(0);
    const [redactMode, setRedactMode] = useState(false);
    const [redactionMode, setRedactionMode] = useState('mosaic');
    const [redactionColor, setRedactionColor] = useState(DEFAULT_REDACTION_COLOR);

    const exportSettings = settings.export || DEFAULT_EXPORT_SETTINGS;
    const { direction, showWave: wave, gap, margin, seamStrength, gridPreset, backgroundColor, radius } = settings;
    const { format: exportFormat, quality, sizeMode, customEdge } = exportSettings;
    // Quality only affects encoding, so it is left out to keep quality edits from redrawing the canvas.
    const renderSettings = useMemo(() => ({
        direction, showWave: wave, gap, margin, seamStrength, gridPreset, backgroundColor, radius,
        export: { format: exportFormat, sizeMode, customEdge }
    }), [direction, wave, gap, margin, seamStrength, gridPreset, backgroundColor, radius, exportFormat, sizeMode, customEdge]);
    const format = getExportFormat(exportSettings.format);
    const support = getExportSupport();
    const showWave = settings.showWave !== false;
    const previewMode = settings.previewMode === 'width' ? 'width' : 'fit';
    const effectivePreviewMode = redactMode ? 'fit' : previewMode;
    const gridDirect = settings.direction === 'collage' && (settings.gridPreset || 'auto') !== 'auto';
    const qualityValue = Math.round((exportSettings.quality ?? DEFAULT_EXPORT_SETTINGS.quality) * 100);
    const sliceHeight = Number(exportSettings.sliceHeight) || 0;
    const isCustomized = (
        settings.gap > 0
        || settings.margin > 0
        || settings.radius > 0
        || settings.backgroundColor !== 'transparent'
        || settings.seamStrength !== 'regular'
        || exportSettings.format !== 'png'
        || exportSettings.sizeMode !== 'auto'
        || exportSettings.quality !== DEFAULT_EXPORT_SETTINGS.quality
        || sliceHeight > 0
        || previewMode !== 'fit'
        || (settings.gridPreset || 'auto') !== 'auto'
    );

    useEffect(() => {
        if (!isSettingsOpen) return undefined;

        const close = () => {
            const node = advancedRef.current;
            if (!node) return;
            node.open = false;
            setIsSettingsOpen(false);
            node.querySelector('summary')?.focus();
        };
        const handleKeyDown = (event) => {
            if (event.key === 'Escape') close();
        };
        const handlePointerDown = (event) => {
            if (!advancedRef.current?.contains(event.target)) close();
        };

        document.addEventListener('keydown', handleKeyDown);
        document.addEventListener('pointerdown', handlePointerDown, true);
        return () => {
            document.removeEventListener('keydown', handleKeyDown);
            document.removeEventListener('pointerdown', handlePointerDown, true);
        };
    }, [isSettingsOpen]);

    useEffect(() => () => {
        generationRef.current += 1;
        if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
        clearRenderCache();
    }, []);

    // Release decoded bitmaps for images that left the list; the cache itself
    // is only cleared when the component unmounts.
    useEffect(() => {
        pruneRenderCache(images);
    }, [images]);

    useEffect(() => {
        if (images.length === 0) return undefined;

        let cancelled = false;
        const generation = ++generationRef.current;
        const isCurrentGeneration = () => !cancelled && generation === generationRef.current;

        setError('');
        setActionMessage(null);
        setIsGenerating(true);

        const generateImage = async () => {
            const startedAt = performance.now();
            try {
                const loadedImages = await loadImagesForRender(images);
                if (!isCurrentGeneration()) return;
                const decodedAt = performance.now();

                setSourceImages(loadedImages);
                const canvas = canvasRef.current;
                if (!canvas) {
                    const error = new Error('Canvas not ready');
                    error.code = 'canvasMissing';
                    throw error;
                }

                const previewPlan = createStitchPlan(loadedImages, renderSettings);
                const preliminary = getExportDimensions(
                    previewPlan.totalWidth,
                    previewPlan.totalHeight,
                    renderSettings.export
                );
                const maxPixels = preliminary.width * preliminary.height > SAFE_CANVAS_AREA
                    ? getSafeMaxPixels(preliminary.width * preliminary.height)
                    : DEFAULT_OUTPUT_LIMITS.maxPixels;
                const plan = renderStitch(canvas, loadedImages, renderSettings, { maxPixels });
                applyRedactions(canvas, redactions);

                if (import.meta.env.DEV) {
                    const drawnAt = performance.now();
                    window.__stitchDebug = {
                        ...(window.__stitchDebug || {}),
                        lastRender: {
                            decode: Math.round(decodedAt - startedAt),
                            draw: Math.round(drawnAt - decodedAt),
                            total: Math.round(drawnAt - startedAt),
                            width: plan.width,
                            height: plan.height,
                            format: plan.format.id
                        }
                    };
                }

                setRendered({
                    canvas,
                    width: plan.width,
                    height: plan.height,
                    scale: plan.scale,
                    format: plan.format,
                    sizeMode: plan.exportSettings?.sizeMode,
                    customEdge: plan.exportSettings?.customEdge,
                    binding: plan.binding,
                    maxPixels: plan.maxPixels,
                    flattened: plan.flattened
                });
            } catch (generationError) {
                if (isCurrentGeneration()) {
                    setError({ code: generationError.code || 'render', params: generationError.params });
                    setRendered(null);
                }
            } finally {
                if (isCurrentGeneration()) setIsGenerating(false);
            }
        };

        // Coalesce rapid slider/segmented changes into one render.
        const timer = window.setTimeout(generateImage, 160);

        return () => {
            cancelled = true;
            window.clearTimeout(timer);
            if (generationRef.current === generation) generationRef.current += 1;
        };
    }, [images, renderSettings, redactions, retryKey]);

    const output = useMemo(() => {
        if (!rendered) return null;
        const { canvas, ...result } = rendered;
        let encoding;
        const getBlob = () => {
            if (!encoding) {
                encoding = canvasToBlob(canvas, result.format.mime, result.format.lossy ? quality : undefined);
                encoding.then(
                    (blob) => {
                        if (currentGetBlobRef.current === getBlob) setEncodedSize({ getBlob, bytes: blob.size });
                    },
                    () => { encoding = null; }
                );
            }
            return encoding;
        };
        return { ...result, getBlob };
    }, [rendered, quality]);

    useEffect(() => {
        currentGetBlobRef.current = output?.getBlob ?? null;
    }, [output]);

    useEffect(() => {
        if (!output || isGenerating) return undefined;
        // Give the preview a chance to paint and skip size work for superseded edits.
        const sizeTimer = window.setTimeout(output.getBlob, SIZE_ENCODE_DELAY_MS);
        return () => window.clearTimeout(sizeTimer);
    }, [output, isGenerating]);

    const estimate = useMemo(() => {
        if (!sourceImages || sourceImages.length === 0) return null;
        const plan = createStitchPlan(sourceImages, settings);
        const exportOptions = settings.export || DEFAULT_EXPORT_SETTINGS;
        const preliminary = getExportDimensions(plan.totalWidth, plan.totalHeight, exportOptions);
        const safeMaxPixels = preliminary.width * preliminary.height > SAFE_CANVAS_AREA
            ? getSafeMaxPixels(preliminary.width * preliminary.height)
            : DEFAULT_OUTPUT_LIMITS.maxPixels;
        const dimensions = getExportDimensions(
            plan.totalWidth,
            plan.totalHeight,
            exportOptions,
            { maxPixels: safeMaxPixels }
        );
        const longDimensions = getExportDimensions(
            plan.totalWidth,
            plan.totalHeight,
            { ...exportOptions, sizeMode: 'long' },
            { maxPixels: safeMaxPixels }
        );
        return {
            ...dimensions,
            megapixels: (dimensions.width * dimensions.height) / 1_000_000,
            deviceCapped: dimensions.maxPixels < DEFAULT_OUTPUT_LIMITS.maxPixels,
            longWidth: longDimensions.width,
            longHeight: longDimensions.height,
            longHelps: longDimensions.width > dimensions.width
        };
    }, [settings, sourceImages]);

    const updateSettings = useCallback((patch, options) => {
        if (!changesSettings(settings, patch)) return;
        onSettingsChange((previous) => ({ ...previous, ...patch }), options);
    }, [onSettingsChange, settings]);

    const updateExport = useCallback((patch, options) => {
        if (!changesSettings(exportSettings, patch)) return;
        onSettingsChange((previous) => ({
            ...previous,
            export: { ...DEFAULT_EXPORT_SETTINGS, ...previous.export, ...patch }
        }), options);
    }, [exportSettings, onSettingsChange]);

    const resetSettings = useCallback(() => {
        onResetSettings();
    }, [onResetSettings]);

    const triggerDownload = useCallback((blob, filename) => {
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.download = filename;
        link.href = url;
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 2000);
    }, []);

    const handleDownload = useCallback(async () => {
        if (exportInFlightRef.current || !output || !canvasRef.current) return;

        exportInFlightRef.current = true;
        setIsExporting(true);
        try {
            const stamp = downloadStamp();
            const base = `stitch-${settings.direction}-${stamp}`;
            const ranges = getSliceRanges(output.height, sliceHeight);

            if (ranges.length > 1) {
                const slices = await sliceCanvasToBlobs(canvasRef.current, {
                    sliceHeight,
                    mime: output.format.mime,
                    quality: output.format.lossy ? exportSettings.quality : undefined
                });
                for (const slice of slices) {
                    triggerDownload(
                        slice.blob,
                        sliceFilename(base, slice.index, slices.length, output.format.ext)
                    );
                    await new Promise((resolve) => window.setTimeout(resolve, 150));
                }
                setActionMessage({ key: 'canvas.slicesExported', params: { count: slices.length }, tone: 'success' });
                return;
            }

            triggerDownload(await output.getBlob(), `${base}.${output.format.ext}`);
            setActionMessage(null);
        } catch {
            setActionMessage({ key: 'canvas.exportError', tone: 'error' });
        } finally {
            exportInFlightRef.current = false;
            setIsExporting(false);
        }
    }, [exportSettings.quality, output, settings.direction, sliceHeight, triggerDownload]);

    const handleDownloadPdf = useCallback(async () => {
        if (exportInFlightRef.current || !canvasRef.current || !output) return;

        exportInFlightRef.current = true;
        setIsExporting(true);
        try {
            const blob = await canvasToPdfBlob(canvasRef.current, { sliceHeight });
            triggerDownload(blob, `stitch-${settings.direction}-${downloadStamp()}.pdf`);
            setActionMessage({ key: 'canvas.pdfExported', tone: 'success' });
        } catch {
            setActionMessage({ key: 'canvas.pdfError', tone: 'error' });
        } finally {
            exportInFlightRef.current = false;
            setIsExporting(false);
        }
    }, [output, settings.direction, sliceHeight, triggerDownload]);

    const handleCopy = async () => {
        if (!output || !canvasRef.current) return;

        try {
            if (!navigator.clipboard?.write || !window.ClipboardItem) {
                throw Object.assign(new Error('Copy unsupported'), { code: 'copyUnsupported' });
            }

            const png = output.format.mime === 'image/png'
                ? output.getBlob()
                : canvasToBlob(canvasRef.current, 'image/png');
            await navigator.clipboard.write([
                new window.ClipboardItem({ 'image/png': png })
            ]);
            setIsCopied(true);
            setActionMessage(null);
            if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
            copyTimerRef.current = window.setTimeout(() => setIsCopied(false), 1500);
        } catch (copyError) {
            setActionMessage({
                key: copyError.code === 'copyUnsupported' ? 'canvas.copyUnsupported' : 'canvas.copyError',
                tone: 'error'
            });
        }
    };

    const addRedaction = useCallback((rectangle) => {
        onRedactionsChange((previous) => [...previous, {
            ...rectangle,
            mode: redactionMode,
            color: redactionColor
        }]);
    }, [onRedactionsChange, redactionColor, redactionMode]);

    const undoRedaction = useCallback(() => {
        onRedactionsChange((previous) => previous.slice(0, -1));
    }, [onRedactionsChange]);

    const clearRedactions = useCallback(() => {
        onRedactionsChange(() => []);
    }, [onRedactionsChange]);

    const toggleRedactMode = useCallback(() => {
        setActionMessage(null);
        if (redactMode) {
            setRedactMode(false);
            return;
        }
        setRedactMode(true);
    }, [redactMode]);

    const hasResult = Boolean(output) && !error && !isGenerating;
    const outputFormat = output?.format || format;
    const sliceCount = output ? getSliceRanges(output.height, sliceHeight).length : 1;

    useEffect(() => {
        const handleKeyDown = (event) => {
            const saveShortcut = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's';
            if (!saveShortcut || isEditableTarget(event.target, { allowSelect: true })) return;
            event.preventDefault();
            if (hasResult) handleDownload();
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [hasResult, handleDownload]);

    const deviceCapped = output?.maxPixels < DEFAULT_OUTPUT_LIMITS.maxPixels;
    const scaleNote = (() => {
        if (!output || output.scale >= 1) return '';
        const binding = output.binding;
        if (output.sizeMode === 'width1080') {
            return binding === 'width' ? t('canvas.scaleWidth1080') : t('canvas.scale');
        }
        if (output.sizeMode === 'edge4096') {
            return binding === 'edge' ? t('canvas.scale4096') : t('canvas.scale');
        }
        if (output.sizeMode === 'custom') {
            return binding === 'edge' ? t('canvas.scaleCustom', { edge: output.customEdge ?? exportSettings.customEdge }) : t('canvas.scale');
        }
        if (binding === 'pixels' && deviceCapped) return t('canvas.scaleDevice');
        return t('canvas.scale');
    })();
    const outputBytes = output && encodedSize?.getBlob === output.getBlob ? encodedSize.bytes : 0;
    const sizeLabel = output
        ? [formatBytes(outputBytes), scaleNote].filter(Boolean).join(' · ')
        : '';

    return (
        <div className="stitch">
            <div className="stitch-toolbar">
                <div className="segmented" role="group" aria-label={t('canvas.directionAria')}>
                    {DIRECTIONS.map((direction) => (
                        <button
                            key={direction}
                            type="button"
                            className={settings.direction === direction ? 'is-active' : ''}
                            aria-pressed={settings.direction === direction}
                            onClick={() => updateSettings({ direction })}
                        >
                            {t(`canvas.directions.${direction}`)}
                        </button>
                    ))}
                </div>

                {settings.direction === 'collage' && (
                    <label className="grid-preset">
                        <span className="visually-hidden">{t('canvas.gridLayout')}</span>
                        <select
                            aria-label={t('canvas.gridLayout')}
                            value={settings.gridPreset || 'auto'}
                            onChange={(event) => updateSettings({ gridPreset: event.target.value })}
                        >
                            {GRID_PRESET_IDS.map((id) => (
                                <option key={id} value={id}>{t(`settings.gridPresets.${id}`)}</option>
                            ))}
                        </select>
                    </label>
                )}

                <label className="seam" title={gridDirect ? t('canvas.gridDirectTitle') : undefined}>
                    <input
                        type="checkbox"
                        checked={showWave}
                        disabled={gridDirect}
                        onChange={(event) => updateSettings({ showWave: event.target.checked })}
                    />
                    <span className="seam-box" aria-hidden="true">
                        <svg viewBox="0 0 16 10" fill="none" focusable="false">
                            <path d="M1 5q2-4 4 0t4 0t4 0" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                        </svg>
                    </span>
                    <span className="seam-label">{t('canvas.seam')}</span>
                </label>

                <div className="segmented preview-modes" role="group" aria-label={t('canvas.previewAria')}>
                    <button
                        type="button"
                        className={effectivePreviewMode === 'fit' ? 'is-active' : ''}
                        aria-pressed={effectivePreviewMode === 'fit'}
                        disabled={redactMode}
                        onClick={() => updateSettings({ previewMode: 'fit' })}
                    >
                        {t('canvas.fit')}
                    </button>
                    <button
                        type="button"
                        className={effectivePreviewMode === 'width' ? 'is-active' : ''}
                        aria-pressed={effectivePreviewMode === 'width'}
                        disabled={redactMode}
                        onClick={() => updateSettings({ previewMode: 'width' })}
                    >
                        {t('canvas.width')}
                    </button>
                </div>

                <details
                    className="advanced"
                    ref={advancedRef}
                    onToggle={(event) => setIsSettingsOpen(event.currentTarget.open)}
                >
                    <summary className="advanced-trigger">
                        {t('canvas.settings')}
                        {isCustomized && <span className="advanced-dot" aria-hidden="true" />}
                        {isCustomized && <span className="visually-hidden">{t('canvas.customized')}</span>}
                        <ChevronIcon />
                    </summary>

                    <StitchSettings
                        settings={settings}
                        exportSettings={exportSettings}
                        format={format}
                        support={support}
                        qualityValue={qualityValue}
                        estimate={estimate}
                        sessionStatus={sessionStatus}
                        onSettingChange={updateSettings}
                        onExportChange={updateExport}
                        onResetSettings={resetSettings}
                        onClearSession={onClearSession}
                    />
                </details>
            </div>

            <div className="stage-stack">
                {redactMode && (
                    <div className="redaction-toolbar" role="group" aria-label={t('canvas.maskTool')}>
                        <span className="redaction-toolbar__hint">{t('canvas.maskHint')}</span>
                        <div className="redaction-modes" role="group" aria-label={t('canvas.maskModeAria')}>
                            <button
                                type="button"
                                className={`btn btn--secondary btn--sm${redactionMode === 'mosaic' ? ' is-active' : ''}`}
                                aria-pressed={redactionMode === 'mosaic'}
                                onClick={() => setRedactionMode('mosaic')}
                            >
                                {t('canvas.mosaic')}
                            </button>
                            <button
                                type="button"
                                className={`btn btn--secondary btn--sm${redactionMode === 'color' ? ' is-active' : ''}`}
                                aria-pressed={redactionMode === 'color'}
                                onClick={() => setRedactionMode('color')}
                            >
                                {t('canvas.color')}
                            </button>
                            {redactionMode === 'color' && (
                                <input
                                    type="color"
                                    aria-label={t('canvas.colorAria')}
                                    title={t('canvas.colorAria')}
                                    value={redactionColor}
                                    onChange={(event) => setRedactionColor(event.target.value)}
                                />
                            )}
                        </div>
                        <button
                            type="button"
                            className="btn btn--secondary btn--sm"
                            onClick={undoRedaction}
                            disabled={redactions.length === 0}
                        >
                            {t('canvas.undoMask')}
                        </button>
                        <button
                            type="button"
                            className="btn btn--secondary btn--sm"
                            onClick={clearRedactions}
                            disabled={redactions.length === 0}
                        >
                            {t('canvas.clearMask')}
                        </button>
                        <button type="button" className="btn btn--secondary btn--sm" onClick={toggleRedactMode}>
                            {t('canvas.doneMask')}
                        </button>
                    </div>
                )}
                <StitchStage
                    canvasRef={canvasRef}
                    isGenerating={isGenerating}
                    error={error ? t(`errors.${error.code}`, error.params) : ''}
                    output={output}
                    previewMode={effectivePreviewMode}
                    redactMode={redactMode}
                    onAddRedaction={addRedaction}
                    onRetry={() => setRetryKey((value) => value + 1)}
                />
            </div>

            <div className="stitch-actions">
                <p className="output-meta">
                    <span className="output-meta__label">{t('canvas.output')}</span>
                    {output ? (
                        <span className="output-meta__value mono">
                            {outputFormat.label} · {output.width} × {output.height} px
                        </span>
                    ) : (
                        <span className="output-meta__value is-empty mono">—</span>
                    )}
                    {sizeLabel && <span className="output-meta__size mono">{sizeLabel}</span>}
                </p>

                <p className="visually-hidden" role="status" aria-live="polite">
                    {isGenerating
                        ? t('canvas.generatingStatus')
                        : hasResult && output
                            ? t('canvas.doneStatus', { width: output.width, height: output.height })
                            : ''}
                </p>

                <p className="visually-hidden" role="status" aria-live="polite">
                    {actionMessageText}
                </p>
                {actionMessage && (
                    <p
                        className={`action-message${actionMessage.tone === 'error' ? ' action-message--error' : ''}`}
                        aria-hidden="true"
                    >
                        {actionMessageText}
                    </p>
                )}

                <div className="action-buttons">
                    <button
                        type="button"
                        className={`btn btn--secondary${redactMode ? ' is-active' : ''}`}
                        onClick={toggleRedactMode}
                        disabled={!hasResult}
                        aria-pressed={redactMode}
                        title={t('canvas.maskTitle')}
                    >
                        {redactions.length > 0 ? t('canvas.maskLabelCount', { count: redactions.length }) : t('canvas.maskLabel')}
                    </button>
                    <button
                        type="button"
                        className="btn btn--secondary"
                        onClick={handleCopy}
                        disabled={!hasResult}
                        title={t('canvas.copyTitle')}
                    >
                        {isCopied ? (
                            <>
                                <CheckIcon />
                                {t('canvas.copied')}
                            </>
                        ) : t('canvas.copy')}
                    </button>
                    <span className="visually-hidden" aria-live="polite">
                        {isCopied ? t('canvas.copiedStatus') : ''}
                    </span>
                    <button
                        type="button"
                        className="btn btn--secondary"
                        onClick={handleDownloadPdf}
                        disabled={!hasResult || isExporting}
                        title={sliceCount > 1 ? t('canvas.pdfTitlePages', { count: sliceCount }) : t('canvas.pdfTitle')}
                    >
                        {t('canvas.downloadPdf')}
                    </button>
                    <button
                        type="button"
                        className="btn btn--primary"
                        onClick={handleDownload}
                        disabled={!hasResult || isExporting}
                    >
                        <DownloadIcon />
                        {sliceCount > 1 ? t('canvas.downloadSlices', { count: sliceCount }) : t('canvas.downloadFormat', { format: outputFormat.label })}
                    </button>
                </div>
            </div>
        </div>
    );
};

export default StitchCanvas;
