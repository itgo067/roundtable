import type { Attachment, Modality } from '@chat/sdk';
import { extractDocumentText, readableExtension } from './document-reader';
import { extractPdfText } from './pdf-convert';
import { logger } from './logger';

/**
 * Converts multer in-memory file buffers to SDK Attachment objects. Each file's
 * buffer is converted to a data URI matching the format previously produced by
 * FileReader.readAsDataURL().
 *
 * For PDFs (`application/pdf`), the text content is extracted eagerly at upload
 * time using `extractPdfText` and stored on the attachment as `extractedText` +
 * `pageCount`. This lets downstream code route the PDF to text-only models
 * without re-parsing the binary.
 *
 * Other documents (Word, Excel, PowerPoint, OpenDocument, RTF, EPUB, HTML,
 * CSV, JSON, XML, Markdown, LaTeX...) become `file` attachments whose
 * `extractedText` holds their text, tables (Markdown, per sheet) and slide
 * text + speaker notes (lib/document-reader.ts). Extraction errors are
 * soft-fail: the file still becomes an attachment, with a short note in
 * `extractedText` telling the model why it could not be read.
 *
 * No disk writes — all conversions happen in memory.
 */
export async function extractAttachments(files: Express.Multer.File[]): Promise<Attachment[]> {
  return Promise.all(
    files.map(async (file): Promise<Attachment> => {
      const base64 = `data:${file.mimetype};base64,${Buffer.from(file.buffer).toString('base64')}`;
      const isImage = file.mimetype.startsWith('image/');
      const isPdf = file.mimetype === 'application/pdf' || /\.pdf$/i.test(file.originalname);
      const type: Modality = isImage ? 'image' : isPdf ? 'pdf' : 'file';

      const attachment: Attachment = {
        type,
        base64,
        mimeType: isPdf ? 'application/pdf' : file.mimetype,
        name: file.originalname,
      };

      if (isPdf) {
        try {
          const { text, pageCount, truncated } = await extractPdfText(file.buffer);
          attachment.extractedText = text;
          attachment.pageCount = pageCount;
          if (truncated) {
            logger.warn(
              { name: file.originalname, pageCount },
              'pdf: extraction truncated to 50K chars'
            );
          }
        } catch (err) {
          logger.error(
            { err, name: file.originalname },
            'pdf: extraction failed, sending as opaque file'
          );
          // Soft fail: attachment stays type:"pdf" with base64 but no extractedText.
        }
        return attachment;
      }

      if (!isImage) {
        const ext = readableExtension(file.originalname, file.mimetype);
        if (ext) {
          try {
            const result = await extractDocumentText(Buffer.from(file.buffer), ext);
            attachment.extractedText = result.text || '(el documento no contiene texto legible)';
            if (result.parts !== undefined) attachment.pageCount = result.parts;
            if (result.truncated) {
              logger.warn({ name: file.originalname, ext }, 'document: extraction truncated');
            }
          } catch (err) {
            logger.warn(
              { err: String(err), name: file.originalname, ext },
              'document: extraction failed'
            );
            attachment.extractedText = `(No se pudo leer el contenido de este archivo: ${(err as Error).message})`;
          }
        }
      }

      return attachment;
    })
  );
}
