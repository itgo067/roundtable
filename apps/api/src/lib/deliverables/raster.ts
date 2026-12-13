import { dropFigures, mapFigureAssets, type Asset, type PreparedDocument } from './prepare';
import { gotenbergAvailable, rasterizeToPng } from './services';

/**
 * Office formats (DOCX, PPTX) and the pdfkit fallback only take raster
 * images. SVG (charts, SVG images) and WebP are rasterized to PNG through
 * Gotenberg when it is configured; otherwise those figures are dropped and
 * reported as failed (never silently).
 */
export async function ensureRasterFigures(
  doc: PreparedDocument,
  allowed: readonly string[],
  signal?: AbortSignal
): Promise<PreparedDocument> {
  const needs = (a: Asset) => !allowed.includes(a.mime);
  if (!doc.blocks.some((b) => b.type === 'figure' && needs(b.asset))) return doc;
  if (!gotenbergAvailable()) {
    return dropFigures(
      doc,
      needs,
      'this image type needs the document service (GOTENBERG_URL) to be converted'
    );
  }
  const { doc: mapped, failed } = await mapFigureAssets(doc, async (asset) => {
    if (!needs(asset)) return asset;
    try {
      const png = await rasterizeToPng(asset.data, asset.mime, asset.width, asset.height, signal);
      return { ...asset, mime: 'image/png', data: png };
    } catch {
      return null;
    }
  });
  return failed.length
    ? dropFigures(mapped, (a) => failed.includes(a), 'the image could not be converted to PNG')
    : mapped;
}
