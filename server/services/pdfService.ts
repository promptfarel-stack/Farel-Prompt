import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import type {
  AttendancePrintSettings,
  CustomAttendanceColumn,
  Letterhead,
  LetterPageConfig,
  LetterSignerItem,
  LetterTableData,
  OutgoingLetter,
} from '../../src/types.ts';
import {
  computeF4LandscapeLayoutScale,
  F4_LANDSCAPE_PT,
} from '../utils/attendanceCalculations.ts';
import {
  formatIndonesianMonthYear,
  formatRomanClassName,
  formatTanggalIndonesia,
  resolveSafeStoragePath,
} from '../utils/domain.ts';
import { APP_ROOT, getStoredFileBuffer, UPLOADS_DIR } from '../utils/upload.ts';

export const PAPER_DIMENSIONS: Record<'A4' | 'F4' | 'Legal', [number, number]> = {
  A4: [595.28, 841.89], // 21 x 29.7 cm
  F4: [609.45, 935.43], // 21.5 x 33 cm (Folio)
  Legal: [612.0, 1008.0], // 21.6 x 35.6 cm
};

const mmToPt = (mm: number): number => (mm * 72) / 25.4;

export interface OutgoingLetterPdfInput {
  id: number;
  letter_type: string;
  layout_style: 'centered_title' | 'official_memo' | string;
  paper_size?: 'A4' | 'F4' | 'Legal' | 'Custom' | string;
  kop_first_page_only?: number;
  letterhead?: Letterhead | null;
  page_config?: Partial<LetterPageConfig> | null;
  signers?: LetterSignerItem[] | null;
  sp_meta?: OutgoingLetter['sp_meta'];
  letter_number: string | null;
  nature: string | null;
  attachment_text: string | null;
  subject: string;
  letter_date: string;
  recipient_name: string | null;
  recipient_address: string | null;
  opening_salutation: string | null;
  body_html: string;
  table_data?: LetterTableData | null;
  closing_text: string | null;
  signer_name: string;
  signer_title: string;
  signer_nip: string | null;
  cc_list: string | null;
  include_digital_signature: number;
  include_stamp: number;
  status: string;
}

async function resolveAssetBuffer(storedOrPublicPath: string | null | undefined): Promise<{ buffer: Buffer; isImage: boolean } | null> {
  if (!storedOrPublicPath) return null;
  const isImage = /\.(png|jpe?g)$/i.test(storedOrPublicPath);
  if (storedOrPublicPath.startsWith('/assets/')) {
    const p = path.join(APP_ROOT, 'public', storedOrPublicPath.slice(1));
    if (fs.existsSync(p)) {
      return { buffer: fs.readFileSync(p), isImage };
    }
    return null;
  }
  if (storedOrPublicPath.startsWith('uploads/')) {
    const file = await getStoredFileBuffer(storedOrPublicPath);
    if (file) {
      return { buffer: file.buffer, isImage: isImage || /^image\/(png|jpe?g)/i.test(file.mimeType) };
    }
    return null;
  }
  try {
    const file = await getStoredFileBuffer(storedOrPublicPath);
    if (file) {
      return { buffer: file.buffer, isImage: isImage || /^image\/(png|jpe?g)/i.test(file.mimeType) };
    }
    const p = resolveSafeStoragePath(UPLOADS_DIR, storedOrPublicPath);
    if (fs.existsSync(p)) {
      return { buffer: fs.readFileSync(p), isImage };
    }
  } catch {
    return null;
  }
  return null;
}

interface ParsedBlock {
  type: 'paragraph' | 'list-item' | 'pagebreak';
  index?: number;
  bullet?: boolean;
  align: 'left' | 'center' | 'right' | 'justify';
  runs: Array<{ text: string; bold: boolean; italic: boolean; underline: boolean }>;
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

function parseInlineRuns(htmlFragment: string): Array<{ text: string; bold: boolean; italic: boolean; underline: boolean }> {
  const runs: Array<{ text: string; bold: boolean; italic: boolean; underline: boolean }> = [];
  const normalized = htmlFragment.replace(/<br\s*\/?>/gi, '\n');
  const tokenRegex = /(<\/?(?:b|strong|i|em|u)[^>]*>)/gi;
  let bold = false;
  let italic = false;
  let underline = false;
  let lastIdx = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(normalized)) !== null) {
    if (match.index > lastIdx) {
      const rawText = normalized.slice(lastIdx, match.index).replace(/<[^>]+>/g, '');
      const text = decodeHtmlEntities(rawText);
      if (text) runs.push({ text, bold, italic, underline });
    }
    const tag = match[1].toLowerCase();
    if (tag.startsWith('</')) {
      if (tag.includes('b') || tag.includes('strong')) bold = false;
      if (tag.includes('i') || tag.includes('em')) italic = false;
      if (tag.includes('u')) underline = false;
    } else {
      if (tag.includes('b') || tag.includes('strong')) bold = true;
      if (tag.includes('i') || tag.includes('em')) italic = true;
      if (tag.includes('u')) underline = true;
    }
    lastIdx = tokenRegex.lastIndex;
  }

  if (lastIdx < normalized.length) {
    const rawText = normalized.slice(lastIdx).replace(/<[^>]+>/g, '');
    const text = decodeHtmlEntities(rawText);
    if (text) runs.push({ text, bold, italic, underline });
  }

  return runs;
}

function parseRichHtmlToBlocks(html: string): ParsedBlock[] {
  const blocks: ParsedBlock[] = [];
  const rawClean = (html || '').trim();
  if (!rawClean) return blocks;

  const segments = rawClean.split(/<!--\s*pagebreak\s*-->|<hr[^>]*class=["'][^"']*page-break[^"']*["'][^>]*\/?>|<div[^>]*style=["'][^"']*page-break-before\s*:\s*always[^"']*["'][^>]*>\s*<\/div>/gi);

  segments.forEach((segment, segIdx) => {
    if (segIdx > 0) {
      blocks.push({ type: 'pagebreak', align: 'left', runs: [] });
    }
    const clean = segment.trim();
    if (!clean) return;

    const blockRegex = /<(p|div|li|ol|ul|h[1-4])([^>]*)>([\s\S]*?)<\/\1>/gi;
    let handled = false;
    let match: RegExpExecArray | null;

    const extractAlign = (attrs: string): 'left' | 'center' | 'right' | 'justify' => {
      if (/text-align:\s*center/i.test(attrs)) return 'center';
      if (/text-align:\s*right/i.test(attrs)) return 'right';
      if (/text-align:\s*justify/i.test(attrs)) return 'justify';
      return 'left';
    };

    while ((match = blockRegex.exec(clean)) !== null) {
      handled = true;
      const tag = match[1].toLowerCase();
      const attrs = match[2] || '';
      const inner = match[3] || '';

      if (tag === 'ol' || tag === 'ul') {
        const liRegex = /<li([^>]*)>([\s\S]*?)<\/li>/gi;
        let liMatch: RegExpExecArray | null;
        let idx = 1;
        while ((liMatch = liRegex.exec(inner)) !== null) {
          blocks.push({
            type: 'list-item',
            index: tag === 'ol' ? idx++ : undefined,
            bullet: tag === 'ul',
            align: extractAlign(liMatch[1] || ''),
            runs: parseInlineRuns(liMatch[2] || ''),
          });
        }
      } else {
        const runs = parseInlineRuns(inner);
        if (runs.length > 0) {
          blocks.push({
            type: 'paragraph',
            align: extractAlign(attrs),
            runs: tag.startsWith('h') ? runs.map((r) => ({ ...r, bold: true })) : runs,
          });
        }
      }
    }

    if (!handled) {
      const runs = parseInlineRuns(clean);
      if (runs.length > 0) {
        blocks.push({ type: 'paragraph', align: 'left', runs });
      }
    }
  });

  return blocks;
}

function renderRuns(
  doc: PDFKit.PDFDocument,
  runs: Array<{ text: string; bold: boolean; italic: boolean; underline: boolean }>,
  options: { width: number; align: 'left' | 'center' | 'right' | 'justify'; x?: number; fontSize?: number; useSans?: boolean },
): void {
  if (runs.length === 0) return;
  const fSize = options.fontSize || 10.8;
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    const isLast = i === runs.length - 1;
    let font = options.useSans ? 'Helvetica' : 'Times-Roman';
    if (options.useSans) {
      if (run.bold && run.italic) font = 'Helvetica-BoldOblique';
      else if (run.bold) font = 'Helvetica-Bold';
      else if (run.italic) font = 'Helvetica-Oblique';
    } else {
      if (run.bold && run.italic) font = 'Times-BoldItalic';
      else if (run.bold) font = 'Times-Bold';
      else if (run.italic) font = 'Times-Italic';
    }

    doc.font(font).fontSize(fSize);
    const callOpts: PDFKit.Mixins.TextOptions = {
      width: options.width,
      align: options.align,
      underline: run.underline,
      continued: !isLast,
      lineGap: 2.2,
    };
    if (i === 0 && options.x !== undefined) {
      doc.text(run.text, options.x, doc.y, callOpts);
    } else {
      doc.text(run.text, callOpts);
    }
  }
}

export async function generateOutgoingLetterPdf(
  letter: OutgoingLetterPdfInput,
  settings: Record<string, string>,
): Promise<Buffer> {
  const lh = letter.letterhead;
  const pageCfg: LetterPageConfig = {
    paperSize: (letter.page_config?.paperSize || letter.paper_size || 'A4') as LetterPageConfig['paperSize'],
    orientation: letter.page_config?.orientation === 'landscape' ? 'landscape' : 'portrait',
    customWidthMm: letter.page_config?.customWidthMm || 215,
    customHeightMm: letter.page_config?.customHeightMm || 330,
    marginTopMm: letter.page_config?.marginTopMm ?? 12,
    marginBottomMm: letter.page_config?.marginBottomMm ?? 15,
    marginLeftMm: letter.page_config?.marginLeftMm ?? 18,
    marginRightMm: letter.page_config?.marginRightMm ?? 18,
    headerText: letter.page_config?.headerText || '',
    footerText: letter.page_config?.footerText || '',
    showPageNumbers: Boolean(letter.page_config?.showPageNumbers),
    kopFirstPageOnly:
      letter.page_config?.kopFirstPageOnly !== undefined
        ? Boolean(letter.page_config.kopFirstPageOnly)
        : letter.kop_first_page_only !== undefined
          ? letter.kop_first_page_only === 1
          : true,
    fontSizePt: letter.page_config?.fontSizePt || 10.8,
    lineHeight: letter.page_config?.lineHeight || 1.35,
    layoutVariant: letter.page_config?.layoutVariant || 'standard',
    inspectorCheckBoxText: letter.page_config?.inspectorCheckBoxText || '',
  };

  let rawW = 595.28;
  let rawH = 841.89;
  if (pageCfg.paperSize === 'Custom') {
    rawW = mmToPt(Math.max(100, Math.min(450, pageCfg.customWidthMm || 215)));
    rawH = mmToPt(Math.max(100, Math.min(500, pageCfg.customHeightMm || 330)));
  } else if (pageCfg.paperSize === 'F4') {
    [rawW, rawH] = PAPER_DIMENSIONS.F4;
  } else if (pageCfg.paperSize === 'Legal') {
    [rawW, rawH] = PAPER_DIMENSIONS.Legal;
  } else {
    [rawW, rawH] = PAPER_DIMENSIONS.A4;
  }

  const pageWidth = pageCfg.orientation === 'landscape' ? Math.max(rawW, rawH) : Math.min(rawW, rawH);
  const pageHeight = pageCfg.orientation === 'landscape' ? Math.min(rawW, rawH) : Math.max(rawW, rawH);

  const leftMargin = Math.max(24, mmToPt(pageCfg.marginLeftMm));
  const rightMargin = Math.max(24, mmToPt(pageCfg.marginRightMm));
  const topMargin = Math.max(20, mmToPt(pageCfg.marginTopMm));
  const bottomMargin = Math.max(28, mmToPt(pageCfg.marginBottomMm));
  const maxContentY = pageHeight - bottomMargin;
  const contentWidth = pageWidth - leftMargin - rightMargin;

  // Resolve kop assets from selected letterhead or school settings fallback
  const useCustomKopImg = lh ? lh.mode === 'custom_image' : settings.kop_mode === 'custom_image';
  const customKopAsset = useCustomKopImg
    ? await resolveAssetBuffer(lh ? lh.custom_image_path : settings.kop_custom_image_path)
    : null;
  const kopLeftLogo = await resolveAssetBuffer(
    lh ? lh.left_logo_path || '/assets/logo-jaya-raya.jpg' : settings.kop_logo_path || '/assets/logo-jaya-raya.jpg',
  );
  const showRightLogo = lh ? lh.show_right_logo === 1 : settings.kop_show_school_logo_right === '1';
  const rightLogo = showRightLogo
    ? await resolveAssetBuffer(lh ? lh.right_logo_path || settings.logo_path : settings.logo_path)
    : null;

  const stampAsset = letter.include_stamp === 1 ? await resolveAssetBuffer(settings.stamp_image_path) : null;
  const signAsset = letter.include_digital_signature === 1 ? await resolveAssetBuffer(settings.signature_image_path) : null;

  const useSansFont = lh?.font_family === 'sans';
  const fontRegular = useSansFont ? 'Helvetica' : 'Times-Roman';
  const fontBold = useSansFont ? 'Helvetica-Bold' : 'Times-Bold';

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: [pageWidth, pageHeight],
      margins: { top: topMargin, bottom: bottomMargin, left: leftMargin, right: rightMargin },
      bufferPages: true,
      info: {
        Title: `${letter.letter_type} - ${letter.subject}`,
        Author: settings.school_name || 'SD NEGERI DURI KOSAMBI 04 PAGI',
        Subject: `NPSN ${settings.npsn || '20202080'} (${pageCfg.paperSize})`,
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const drawKopSurat = (startY: number): number => {
      if (customKopAsset && customKopAsset.isImage) {
        doc.image(customKopAsset.buffer, leftMargin, startY, { width: contentWidth });
        return startY + 110;
      }

      const cfg = lh?.config || {};
      const logoLeftFitW = cfg.leftLogoWidthPx ? Math.min(72, Math.max(40, cfg.leftLogoWidthPx * 0.75)) : 56;
      const logoRightFitW = cfg.rightLogoWidthPx ? Math.min(72, Math.max(40, cfg.rightLogoWidthPx * 0.75)) : 54;

      if (kopLeftLogo && kopLeftLogo.isImage) {
        doc.image(kopLeftLogo.buffer, leftMargin, startY, { fit: [logoLeftFitW, 72] });
      }
      if (rightLogo && rightLogo.isImage) {
        doc.image(rightLogo.buffer, pageWidth - rightMargin - logoRightFitW, startY, { fit: [logoRightFitW, 72] });
      }

      const textStartX = leftMargin + logoLeftFitW + 6;
      const textWidth = showRightLogo
        ? Math.max(180, contentWidth - logoLeftFitW - logoRightFitW - 14)
        : Math.max(220, contentWidth - logoLeftFitW - 8);

      const l1 = lh ? lh.line1 : settings.kop_line1 || 'PEMERINTAH PROVINSI DAERAH KHUSUS IBUKOTA JAKARTA';
      const l2 = lh ? lh.line2 : settings.kop_line2 || 'DINAS PENDIDIKAN';
      const l3 = lh ? lh.line3 : settings.kop_line3 || 'SD NEGERI DURI KOSAMBI 04 PG';
      const addr1 = lh ? lh.address_line1 : settings.kop_address_line1 || 'Jalan Raya Duri Kosambi No.34 Rt. 010/02 Kel. Duri Kosambi';
      const addr2 = lh ? lh.address_line2 : settings.kop_address_line2 || 'Kec. Cengkareng Jakarta Barat 11750';
      const phone = lh ? lh.phone : settings.phone;
      const email = lh ? lh.email : settings.email;
      const postal = lh?.postal_code || '11750';
      const showPostalRight = lh?.show_postal_right === 1;
      const showNpsn = lh ? lh.show_npsn === 1 : settings.kop_show_npsn === '1';

      let curY = startY + 2;
      if (l1) {
        doc.font(fontRegular).fontSize(cfg.fontSizeLine1Pt || 11).fillColor('#000000').text(l1, textStartX, curY, {
          width: textWidth,
          align: 'center',
        });
        curY = doc.y + 1;
      }
      if (l2) {
        doc.font(fontRegular).fontSize(cfg.fontSizeLine2Pt || 11).text(l2, textStartX, curY, {
          width: textWidth,
          align: 'center',
        });
        curY = doc.y + 1;
      }
      doc.font(fontBold).fontSize(cfg.fontSizeLine3Pt || 17).text(l3, textStartX, curY, {
        width: textWidth,
        align: 'center',
      });
      curY = doc.y + 1;

      if (addr1) {
        doc.font(fontRegular).fontSize(cfg.fontSizeAddressPt || 9.8).text(addr1, textStartX, curY, {
          width: textWidth,
          align: 'center',
        });
        curY = doc.y + 1;
      }
      if (addr2) {
        doc.font(fontRegular).fontSize(cfg.fontSizeAddressPt || 9.8).text(addr2, textStartX, curY, {
          width: textWidth,
          align: 'center',
        });
        curY = doc.y + 1;
      }
      if ((phone || email) && !showPostalRight) {
        const contactParts = [
          phone ? `Telp. ${phone}` : '',
          email ? `email : ${email}` : '',
        ].filter(Boolean);
        doc.font(fontRegular).fontSize(9.8).text(contactParts.join(' '), textStartX, curY, {
          width: textWidth,
          align: 'center',
        });
        curY = doc.y + 1;
      }
      if (showNpsn) {
        doc.font(fontRegular).fontSize(9.5).text(`NPSN : ${settings.npsn || '20202080'}`, textStartX, curY, {
          width: textWidth,
          align: 'center',
        });
        curY = doc.y + 1;
      }

      if (showPostalRight && postal) {
        doc.font(fontBold).fontSize(9.5).text(`KODE POS ${postal}`, leftMargin, Math.max(curY, startY + 62), {
          width: contentWidth,
          align: 'right',
        });
        curY = doc.y + 2;
      }

      const ruleY = Math.max(curY + 3, startY + 76);
      const ruleStyle = lh?.rule_style || 'triple';
      doc.save();
      if (ruleStyle === 'single') {
        doc.lineWidth(1.5).moveTo(leftMargin, ruleY).lineTo(pageWidth - rightMargin, ruleY).stroke('#000000');
      } else if (ruleStyle === 'double') {
        doc.lineWidth(2.0).moveTo(leftMargin, ruleY).lineTo(pageWidth - rightMargin, ruleY).stroke('#000000');
        doc.lineWidth(0.9).moveTo(leftMargin, ruleY + 3.2).lineTo(pageWidth - rightMargin, ruleY + 3.2).stroke('#000000');
      } else {
        doc.lineWidth(1.0).moveTo(leftMargin, ruleY).lineTo(pageWidth - rightMargin, ruleY).stroke('#000000');
        doc.lineWidth(2.2).moveTo(leftMargin, ruleY + 3).lineTo(pageWidth - rightMargin, ruleY + 3).stroke('#000000');
        doc.lineWidth(1.0).moveTo(leftMargin, ruleY + 6.2).lineTo(pageWidth - rightMargin, ruleY + 6.2).stroke('#000000');
      }
      doc.restore();
      return ruleY + 14;
    };

    const addLetterPage = (): number => {
      const nextTop = pageCfg.headerText ? topMargin + 14 : topMargin;
      doc.addPage({
        size: [pageWidth, pageHeight],
        margins: { top: nextTop, bottom: bottomMargin, left: leftMargin, right: rightMargin },
      });
      if (!pageCfg.kopFirstPageOnly) {
        const afterKop = drawKopSurat(nextTop);
        doc.y = afterKop;
        return afterKop;
      }
      doc.y = nextTop;
      return nextTop;
    };

    // 1. KOP SURAT PAGE 1
    doc.y = drawKopSurat(pageCfg.headerText ? topMargin + 12 : topMargin);

    const formattedDate = `${settings.city_name || 'Jakarta'}, ${formatTanggalIndonesia(letter.letter_date)}`;

    // 2. HEADER BLOCK
    if (letter.layout_style === 'centered_title') {
      const titleText = (letter.subject || letter.letter_type).toUpperCase();
      doc.font('Times-Bold').fontSize(12).fillColor('#000000').text(titleText, leftMargin, doc.y, {
        width: contentWidth,
        align: 'center',
        underline: true,
      });
      doc
        .font('Times-Roman')
        .fontSize(10.8)
        .text(`Nomor : ${letter.letter_number || '____/____/____'}`, leftMargin, doc.y + 2, {
          width: contentWidth,
          align: 'center',
        });
      doc.moveDown(0.75);
    } else {
      const metaStartY = doc.y;
      const leftColW = Math.min(275, contentWidth * 0.54);
      const rightColX = leftMargin + leftColW + 18;
      const rightColW = contentWidth - leftColW - 18;

      const labelW = 62;
      const colonW = 10;
      const valW = Math.max(120, leftColW - labelW - colonW);

      const metaRows: Array<[string, string]> = [
        ['Nomor', letter.letter_number || '(Belum bernomor)'],
        ['Sifat', letter.nature || 'Biasa'],
        ['Lampiran', letter.attachment_text || '-'],
        ['Hal', letter.subject],
      ];

      let curLeftY = metaStartY;
      for (const [label, val] of metaRows) {
        doc.font('Times-Roman').fontSize(10.5).fillColor('#000000').text(label, leftMargin, curLeftY, { width: labelW });
        doc.text(':', leftMargin + labelW, curLeftY, { width: colonW });
        doc.font(label === 'Hal' ? 'Times-Bold' : 'Times-Roman').text(val, leftMargin + labelW + colonW, curLeftY, {
          width: valW,
        });
        curLeftY = doc.y + 1.5;
      }

      // Right column: Date + Kepada Yth. (matches Photo 1 & Photo 2)
      let curRightY = metaStartY;
      doc.font('Times-Roman').fontSize(10.5).text(formattedDate, rightColX, curRightY, {
        width: rightColW,
        align: 'left',
      });
      curRightY = doc.y + 6;
      if (letter.recipient_name) {
        doc.font('Times-Roman').fontSize(10.5).text('Kepada', rightColX, curRightY, { width: rightColW });
        doc.text(`Yth. ${letter.recipient_name}`, rightColX, doc.y + 1, { width: rightColW });
        if (letter.recipient_address) {
          doc.text(letter.recipient_address, rightColX, doc.y + 1, { width: rightColW });
        }
        curRightY = doc.y;
      }

      doc.y = Math.max(curLeftY, curRightY) + 12;
    }

    // 2B. SP METADATA CALLOUT (IF SP TEMPLATE)
    if (letter.sp_meta && letter.sp_meta.level) {
      const spParts = [
        `Tingkat: ${letter.sp_meta.level}`,
        letter.sp_meta.student_name ? `Siswa: ${letter.sp_meta.student_name}` : '',
        letter.sp_meta.class_name ? `Kelas: ${letter.sp_meta.class_name}` : '',
        letter.sp_meta.violation_category ? `Kategori: ${letter.sp_meta.violation_category}` : '',
      ].filter(Boolean);
      if (spParts.length > 0) {
        doc.save();
        doc.rect(leftMargin, doc.y, contentWidth, 20).fillAndStroke('#FEF2F2', '#DC2626');
        doc.font('Times-Bold').fontSize(9.5).fillColor('#991B1B').text(spParts.join('   |   '), leftMargin + 8, doc.y + 5, {
          width: contentWidth - 16,
          lineBreak: false,
        });
        doc.restore();
        doc.y += 26;
      }
    }

    // 3. OPENING SALUTATION
    if (letter.opening_salutation) {
      doc.font('Times-Roman').fontSize(pageCfg.fontSizePt || 10.8).fillColor('#000000').text(letter.opening_salutation, leftMargin, doc.y, {
        width: contentWidth,
        lineGap: 2.2,
      });
      doc.moveDown(0.45);
    }

    // 4. BODY CONTENT (with explicit page break support)
    const blocks = parseRichHtmlToBlocks(letter.body_html);
    for (const block of blocks) {
      if (block.type === 'pagebreak') {
        addLetterPage();
        continue;
      }
      if (doc.y > maxContentY - 38) {
        addLetterPage();
      }
      if (block.type === 'list-item') {
        const prefix = block.bullet ? '•' : `${block.index}.`;
        const indentX = leftMargin + 18;
        const startY = doc.y;
        doc.font('Times-Roman').fontSize(pageCfg.fontSizePt || 10.8).text(prefix, leftMargin + 4, startY, { width: 14 });
        doc.y = startY;
        renderRuns(doc, block.runs, {
          x: indentX,
          width: contentWidth - 18,
          align: block.align,
          fontSize: pageCfg.fontSizePt,
        });
        doc.moveDown(0.28);
      } else {
        renderRuns(doc, block.runs, {
          x: leftMargin,
          width: contentWidth,
          align: block.align,
          fontSize: pageCfg.fontSizePt,
        });
        doc.moveDown(0.42);
      }
    }

    // 4B. EMBEDDED MULTI-PAGE TABLE DATA (IF ENABLED)
    const tableData = letter.table_data;
    if (tableData && tableData.enabled && Array.isArray(tableData.columns) && tableData.columns.length > 0) {
      const cols = tableData.columns;
      const rows = Array.isArray(tableData.rows) ? tableData.rows : [];
      const showNoCol = tableData.showRowNumbers !== false;
      const noColW = showNoCol ? 28 : 0;
      const remainingW = Math.max(100, contentWidth - noColW);

      const usePercent = tableData.widthMode === 'manual' && cols.some((c) => typeof c.widthPercent === 'number' && c.widthPercent > 0);
      const colWidths = usePercent
        ? (() => {
            const totPct = cols.reduce((acc, c) => acc + (c.widthPercent || 15), 0) || 100;
            return cols.map((c) => ((c.widthPercent || 15) / totPct) * remainingW);
          })()
        : (() => {
            const totalWeight = cols.reduce((acc, c) => acc + (c.widthWeight && c.widthWeight > 0 ? c.widthWeight : 1.5), 0) || 1;
            return cols.map((c) => ((c.widthWeight && c.widthWeight > 0 ? c.widthWeight : 1.5) / totalWeight) * remainingW);
          })();

      const allColWidths = showNoCol ? [noColW, ...colWidths] : colWidths;
      const allColXs: number[] = [];
      let runX = leftMargin;
      for (const w of allColWidths) {
        allColXs.push(runX);
        runX += w;
      }

      const tblFontSize = Math.max(7.5, Math.min(11, tableData.fontSizePt || 9.2));
      const padPx = Math.max(2, Math.min(8, tableData.rowPaddingPx ?? 4));
      const borderStyle = tableData.borderStyle || 'solid';
      const hdrBg = tableData.headerBgColor || '#F1F5F9';

      const merges = Array.isArray(tableData.mergedCells) ? tableData.mergedCells : [];
      const hiddenCellSet = new Set<string>();
      const mergeMap = new Map<string, { colspan: number; rowspan: number }>();
      for (const m of merges) {
        mergeMap.set(`${m.row}:${m.col}`, { colspan: Math.max(1, m.colspan), rowspan: Math.max(1, m.rowspan) });
        for (let rr = m.row; rr < m.row + Math.max(1, m.rowspan); rr++) {
          for (let cc = m.col; cc < m.col + Math.max(1, m.colspan); cc++) {
            if (rr !== m.row || cc !== m.col) hiddenCellSet.add(`${rr}:${cc}`);
          }
        }
      }

      const drawLetterTableHeader = (y: number): number => {
        doc.font('Times-Bold').fontSize(tblFontSize);
        const headerTexts = showNoCol ? ['No', ...cols.map((c) => c.label || c.key)] : cols.map((c) => c.label || c.key);
        let maxHeaderH = 22;
        headerTexts.forEach((txt, idx) => {
          const h = doc.heightOfString(txt, { width: Math.max(14, allColWidths[idx] - padPx * 2), align: 'center' }) + padPx * 2 + 2;
          if (h > maxHeaderH) maxHeaderH = h;
        });

        doc.save();
        if (borderStyle !== 'none') {
          doc.lineWidth(0.7).strokeColor('#000000');
          doc.rect(leftMargin, y, contentWidth, maxHeaderH).fillAndStroke(hdrBg, '#000000');
          if (borderStyle === 'solid') {
            for (let i = 1; i < allColXs.length; i++) {
              doc.moveTo(allColXs[i], y).lineTo(allColXs[i], y + maxHeaderH).stroke();
            }
          }
        } else {
          doc.rect(leftMargin, y, contentWidth, maxHeaderH).fill(hdrBg);
        }

        doc.fillColor('#000000').font('Times-Bold').fontSize(tblFontSize);
        headerTexts.forEach((txt, idx) => {
          const textH = doc.heightOfString(txt, { width: Math.max(14, allColWidths[idx] - padPx * 2), align: 'center' });
          const textY = y + Math.max(padPx, (maxHeaderH - textH) / 2);
          doc.text(txt, allColXs[idx] + padPx, textY, {
            width: Math.max(14, allColWidths[idx] - padPx * 2),
            align: 'center',
          });
        });
        doc.restore();
        return y + maxHeaderH;
      };

      doc.y += 4;
      if (doc.y + 46 > maxContentY) {
        addLetterPage();
      }
      let curTableY = drawLetterTableHeader(doc.y);

      for (let rIdx = 0; rIdx < rows.length; rIdx++) {
        const rowObj = rows[rIdx] || {};
        const cellValues = showNoCol
          ? [String(rIdx + 1), ...cols.map((c) => String(rowObj[c.key] ?? '').trim())]
          : cols.map((c) => String(rowObj[c.key] ?? '').trim());

        doc.font('Times-Roman').fontSize(tblFontSize);
        let rowH = Math.max(18, tableData.rowHeightPx || 18);
        cellValues.forEach((val, idx) => {
          if (!val) return;
          const colIdx = showNoCol ? idx - 1 : idx;
          const align = idx === 0 && showNoCol ? 'center' : cols[colIdx]?.align || 'left';
          const h =
            doc.heightOfString(val, {
              width: Math.max(14, allColWidths[idx] - padPx * 2),
              align,
            }) +
            padPx * 2 +
            1;
          if (h > rowH) rowH = h;
        });

        if (curTableY + rowH > maxContentY - 8) {
          const newPageY = addLetterPage();
          curTableY = drawLetterTableHeader(newPageY);
        }

        doc.save();
        doc.lineWidth(0.55).strokeColor('#000000');

        // Draw cell fills & borders
        for (let idx = 0; idx < allColWidths.length; idx++) {
          const dataColIdx = showNoCol ? idx - 1 : idx;
          const styleKey = `${rIdx}:${dataColIdx}`;
          const cellStyle = dataColIdx >= 0 ? tableData.cellStyles?.[styleKey] : undefined;
          if (dataColIdx >= 0 && hiddenCellSet.has(styleKey)) continue;

          const m = dataColIdx >= 0 ? mergeMap.get(styleKey) : undefined;
          let spanW = allColWidths[idx];
          if (m && m.colspan > 1) {
            for (let k = 1; k < m.colspan && idx + k < allColWidths.length; k++) {
              spanW += allColWidths[idx + k];
            }
          }

          if (cellStyle?.bgColor) {
            doc.rect(allColXs[idx], curTableY, spanW, rowH).fill(cellStyle.bgColor);
          }
          if (borderStyle === 'solid') {
            doc.rect(allColXs[idx], curTableY, spanW, rowH).stroke();
          } else if (borderStyle === 'minimal') {
            doc.moveTo(allColXs[idx], curTableY + rowH).lineTo(allColXs[idx] + spanW, curTableY + rowH).stroke();
          }

          const val = cellValues[idx];
          if (val) {
            const align =
              cellStyle?.align ||
              (idx === 0 && showNoCol ? 'center' : cols[dataColIdx]?.align || 'left');
            doc
              .fillColor('#000000')
              .font(cellStyle?.bold ? 'Times-Bold' : cellStyle?.italic ? 'Times-Italic' : 'Times-Roman')
              .fontSize(tblFontSize)
              .text(val, allColXs[idx] + padPx, curTableY + padPx, {
                width: Math.max(14, spanW - padPx * 2),
                align,
              });
          }
        }
        doc.restore();
        curTableY += rowH;
      }

      doc.y = curTableY + 10;
    }

    // 5. CLOSING TEXT
    if (letter.closing_text) {
      if (doc.y > maxContentY - 40) addLetterPage();
      doc.font('Times-Roman').fontSize(pageCfg.fontSizePt || 10.8).fillColor('#000000').text(letter.closing_text, leftMargin, doc.y, {
        width: contentWidth,
        align: 'justify',
        lineGap: 2.2,
      });
      doc.moveDown(0.65);
    }

    // 6. SIGNATURE BLOCK (Supports Photo 1 2x2 grid OR Single/Dual Signer)
    const signersList = Array.isArray(letter.signers) && letter.signers.length > 0 ? letter.signers : null;
    const isMultiGrid = signersList && signersList.length >= 2;

    if (isMultiGrid && signersList) {
      const topLeft = signersList.find((s) => s.slot === 'top_left');
      const topRight = signersList.find((s) => s.slot === 'top_right');
      const bottomLeft = signersList.find((s) => s.slot === 'bottom_left');
      const bottomRight = signersList.find((s) => s.slot === 'bottom_right');
      const gridNeedH = bottomLeft || bottomRight ? 225 : 120;

      if (doc.y > maxContentY - gridNeedH) {
        addLetterPage();
      }

      const halfW = (contentWidth - 28) / 2;
      const colLeftX = leftMargin;
      const colRightX = leftMargin + halfW + 28;

      const drawSignerCell = (signer: LetterSignerItem | undefined, x: number, y: number, allowImages: boolean): number => {
        if (!signer) return y;
        let cy = y;
        doc.font('Times-Roman').fontSize(10).fillColor('#000000');
        if (signer.prefix) {
          doc.text(signer.prefix, x, cy, { width: halfW });
          cy = doc.y + 1;
        }
        doc.text(signer.title, x, cy, { width: halfW });
        cy = doc.y + 4;

        if (allowImages) {
          if (stampAsset && stampAsset.isImage && signer.showStamp !== false) {
            doc.image(stampAsset.buffer, x - 18, cy, { fit: [70, 54] });
          }
          if (signAsset && signAsset.isImage && signer.showSignature !== false) {
            doc.image(signAsset.buffer, x + 12, cy + 2, { fit: [115, 48] });
          }
        }
        cy += 42;
        doc.font('Times-Bold').fontSize(10).text(signer.name || '........................................', x, cy, {
          width: halfW,
          underline: !signer.name?.startsWith('...'),
        });
        cy = doc.y + 1;
        doc.font('Times-Roman').fontSize(10).text(signer.nip ? `NIP. ${signer.nip}` : 'NIP ........................................', x, cy, {
          width: halfW,
        });
        cy = doc.y + 2;
        if (Array.isArray(signer.extraTopLines)) {
          for (const extra of signer.extraTopLines) {
            doc.text(extra, x, cy, { width: halfW });
            cy = doc.y + 1;
          }
        }
        return cy;
      };

      const row1Y = doc.y;
      const endLeft1 = drawSignerCell(topLeft, colLeftX, row1Y, false);
      const endRight1 = drawSignerCell(topRight, colRightX, row1Y, true);
      let nextY = Math.max(endLeft1, endRight1) + 12;

      if (bottomLeft || bottomRight) {
        if (nextY > maxContentY - 100) {
          nextY = addLetterPage();
        }
        const endLeft2 = drawSignerCell(bottomLeft, colLeftX, nextY, false);
        const endRight2 = drawSignerCell(bottomRight, colRightX, nextY, false);
        nextY = Math.max(endLeft2, endRight2) + 8;
      }

      if (pageCfg.inspectorCheckBoxText) {
        const boxW = Math.min(250, halfW);
        const boxX = colRightX;
        doc.save();
        doc.lineWidth(0.75).rect(boxX, nextY + 4, boxW, 22).stroke('#000000');
        doc.font('Times-Roman').fontSize(9.5).text(pageCfg.inspectorCheckBoxText, boxX + 6, nextY + 10, {
          width: boxW - 12,
          lineBreak: false,
        });
        doc.restore();
        nextY += 30;
      }

      doc.y = nextY;
    } else {
      if (doc.y > maxContentY - 130) {
        addLetterPage();
      }
      const sigX = leftMargin + contentWidth - 220;
      const sigW = 220;

      if (letter.layout_style === 'centered_title') {
        doc.font('Times-Roman').fontSize(10.8).fillColor('#000000').text(formattedDate, sigX, doc.y + 2, { width: sigW });
      }
      doc.font('Times-Roman').fontSize(10.8).text(letter.signer_title, sigX, doc.y + 1, { width: sigW });

      const sigBoxTop = doc.y + 4;
      if (stampAsset && stampAsset.isImage) {
        doc.image(stampAsset.buffer, sigX - 24, sigBoxTop, { fit: [78, 62] });
      }
      if (signAsset && signAsset.isImage) {
        doc.image(signAsset.buffer, sigX + 12, sigBoxTop + 2, { fit: [130, 54] });
      }

      doc.y = sigBoxTop + 54;
      doc.font('Times-Bold').fontSize(10.8).text(letter.signer_name, sigX, doc.y, { width: sigW });
      if (letter.signer_nip) {
        doc.font('Times-Roman').fontSize(10.8).text(`NIP. ${letter.signer_nip}`, sigX, doc.y + 1, { width: sigW });
      }
    }

    // 7. CC / TEMBUSAN
    if (letter.cc_list && letter.cc_list.trim()) {
      if (doc.y > maxContentY - 45) addLetterPage();
      doc.moveDown(0.8);
      doc.font('Times-Bold').fontSize(9.8).fillColor('#000000').text('Tembusan:', leftMargin, doc.y);
      const lines = letter.cc_list.split('\n').map((s) => s.trim()).filter(Boolean);
      lines.forEach((line, idx) => {
        doc.font('Times-Roman').fontSize(9.8).text(`${idx + 1}. ${line}`, leftMargin + 8, doc.y + 1);
      });
    }

    // 8. RUNNING HEADER / FOOTER & PAGE NUMBERS
    const range = doc.bufferedPageRange();
    const totalPages = range.count;
    for (let i = 0; i < totalPages; i++) {
      doc.switchToPage(i);
      if (pageCfg.headerText) {
        doc.font('Times-Italic').fontSize(8).fillColor('#64748B').text(pageCfg.headerText, leftMargin, 14, {
          width: contentWidth,
          align: 'right',
          lineBreak: false,
        });
      }
      if (pageCfg.footerText || pageCfg.showPageNumbers) {
        const footerY = pageHeight - 20;
        if (pageCfg.footerText) {
          doc.font('Times-Italic').fontSize(8).fillColor('#64748B').text(pageCfg.footerText, leftMargin, footerY, {
            width: contentWidth * 0.7,
            align: 'left',
            lineBreak: false,
          });
        }
        if (pageCfg.showPageNumbers) {
          doc.font('Times-Roman').fontSize(8).fillColor('#64748B').text(
            `Halaman ${i + 1} dari ${totalPages}`,
            leftMargin + contentWidth * 0.7,
            footerY,
            {
              width: contentWidth * 0.3,
              align: 'right',
              lineBreak: false,
            },
          );
        }
      }
    }

    doc.end();
  });
}

export interface MonthlyAttendancePdfInput {
  academicYearName: string;
  className: string;
  homeroomTeacher?: string | null;
  homeroomNip?: string | null;
  year: number;
  month: number;
  daysInMonth: number;
  holidays?: Record<number, { is_holiday: boolean; notes?: string | null }>;
  printSettings?: Partial<AttendancePrintSettings>;
  rows: Array<{
    nis: string;
    full_name: string;
    dayMap: Record<number, 'H' | 'S' | 'I' | 'A' | 'LIBUR' | null>;
    hadir: number;
    sakit: number;
    izin: number;
    alpha: number;
    totalRecorded: number;
  }>;
}

export async function generateMonthlyAttendancePdf(
  input: MonthlyAttendancePdfInput,
  settings: Record<string, string>,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const pageWidth = F4_LANDSCAPE_PT.widthPt; // 935.43 pt (33 cm)
    const pageHeight = F4_LANDSCAPE_PT.heightPt; // 609.45 pt (21.5 cm)
    const marginL = mmToPt(input.printSettings?.margin_left_mm ?? 8);
    const marginR = mmToPt(input.printSettings?.margin_right_mm ?? 8);
    const marginT = mmToPt(input.printSettings?.margin_top_mm ?? 8);
    const marginB = mmToPt(input.printSettings?.margin_bottom_mm ?? 8);

    const doc = new PDFDocument({
      size: [pageWidth, pageHeight],
      margins: { top: marginT, bottom: marginB, left: marginL, right: marginR },
      info: {
        Title: `Daftar Hadir Siswa (F4 Landscape) - Kelas ${input.className} - ${formatIndonesianMonthYear(input.year, input.month)}`,
        Author: settings.school_name || 'SD NEGERI DURI KOSAMBI 04 PAGI',
        Subject: `NPSN ${settings.npsn || '20202080'}`,
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const tableW = pageWidth - marginL - marginR;
    const colNoAbsW = 26;
    const colNisW = 42;
    const colDayW = 16.2;
    const daysW = 31 * colDayW; // 502.2
    const showTotals = input.printSettings?.show_totals !== false;
    const colSumW = 20;
    const sumW = showTotals ? 4 * colSumW : 0; // H | S | I | A
    const colNameW = tableW - colNoAbsW - colNisW - daysW - sumW;

    const xNoAbs = marginL;
    const xNis = xNoAbs + colNoAbsW;
    const xName = xNis + colNisW;
    const xDaysStart = xName + colNameW;
    const xSumStart = xDaysStart + daysW;

    const headerRow1H = 14;
    const headerRow2H = 13;
    const headerTotalH = headerRow1H + headerRow2H;

    const ayFormatted = (input.academicYearName || '2026/2027').replace('/', '/ ');
    const romanClass = formatRomanClassName(input.className);
    const monthLabel = formatIndonesianMonthYear(input.year, input.month).toUpperCase();

    const drawPageTitle = (): number => {
      doc.font('Times-Bold').fontSize(15).fillColor('#000000').text('DAFTAR HADIR SISWA', marginL, marginT, {
        width: tableW,
        align: 'center',
        lineBreak: false,
      });
      doc.font('Times-Roman').fontSize(12.5).text(
        `${settings.school_name || 'SD NEGERI DURI KOSAMBI 04 PAGI'} · TAHUN PELAJARAN ${ayFormatted}`,
        marginL,
        marginT + 18,
        {
          width: tableW,
          align: 'center',
          lineBreak: false,
        },
      );
      doc.font('Times-Bold').fontSize(11).text(`KELAS : ${input.className} (${romanClass})`, marginL, marginT + 35, {
        width: tableW - 6,
        align: 'right',
        lineBreak: false,
      });
      return marginT + 52;
    };

    const drawTableHeader = (y: number): number => {
      doc.save();
      doc.lineWidth(0.7).strokeColor('#000000');

      doc.rect(marginL, y, tableW, headerTotalH).fillAndStroke('#F8FAFC', '#000000');
      doc.moveTo(xNis, y).lineTo(xNis, y + headerTotalH).stroke();
      doc.moveTo(xName, y).lineTo(xName, y + headerTotalH).stroke();
      doc.moveTo(xDaysStart, y).lineTo(xDaysStart, y + headerTotalH).stroke();
      if (showTotals) doc.moveTo(xSumStart, y).lineTo(xSumStart, y + headerTotalH).stroke();
      doc.moveTo(xDaysStart, y + headerRow1H).lineTo(marginL + tableW, y + headerRow1H).stroke();

      for (let d = 1; d < 31; d++) {
        const dx = xDaysStart + d * colDayW;
        doc.moveTo(dx, y + headerRow1H).lineTo(dx, y + headerTotalH).stroke();
      }
      if (showTotals) {
        for (let s = 1; s < 4; s++) {
          const sx = xSumStart + s * colSumW;
          doc.moveTo(sx, y + headerRow1H).lineTo(sx, y + headerTotalH).stroke();
        }
      }

      doc.font('Helvetica-Bold').fontSize(6.5).fillColor('#000000');
      doc.text('NO', xNoAbs, y + 4, { width: colNoAbsW, align: 'center', lineBreak: false });
      doc.text('ABS', xNoAbs, y + 14, { width: colNoAbsW, align: 'center', lineBreak: false });
      doc.text('NO', xNis, y + 4, { width: colNisW, align: 'center', lineBreak: false });
      doc.text('INDUK', xNis, y + 14, { width: colNisW, align: 'center', lineBreak: false });
      doc.fontSize(7.5).text('NAMA PESERTA DIDIK', xName, y + 9.5, { width: colNameW, align: 'center', lineBreak: false });

      doc.fontSize(7).text(`BULAN : ${monthLabel}`, xDaysStart + 4, y + 3.5, {
        width: daysW - 8,
        align: 'left',
        lineBreak: false,
      });
      if (showTotals) {
        doc.text('JUMLAH', xSumStart, y + 3.5, { width: sumW, align: 'center', lineBreak: false });
      }

      doc.fontSize(6.5);
      for (let d = 1; d <= 31; d++) {
        const dx = xDaysStart + (d - 1) * colDayW;
        doc.text(String(d), dx, y + headerRow1H + 3.5, { width: colDayW, align: 'center', lineBreak: false });
      }
      if (showTotals) {
        ['H', 'S', 'I', 'A'].forEach((lbl, idx) => {
          doc.text(lbl, xSumStart + idx * colSumW, y + headerRow1H + 3.5, { width: colSumW, align: 'center', lineBreak: false });
        });
      }

      doc.restore();
      return y + headerTotalH;
    };

    const showSignatures = input.printSettings?.show_signatures !== false;
    const sigReserve = showSignatures ? 66 : 12;
    const layoutPlan = computeF4LandscapeLayoutScale({
      rowCount: input.rows.length,
      marginTopMm: input.printSettings?.margin_top_mm ?? 8,
      marginBottomMm: input.printSettings?.margin_bottom_mm ?? 8,
      titleBlockPt: 52,
      headerRowPt: headerTotalH,
      signatureBlockPt: sigReserve,
      shrinkPercent: input.printSettings?.shrink_percent ?? 100,
    });

    const startTableY = drawPageTitle();
    const rowH = layoutPlan.rowHeightPt;
    let curY = drawTableHeader(startTableY);

    const anyMonthActivity = input.rows.some((r) => r.totalRecorded > 0);
    const shadeHolidays = input.printSettings?.show_holidays_gray !== false;

    input.rows.forEach((row, idx) => {
      if (curY + rowH > pageHeight - marginB - sigReserve) {
        doc.addPage({ size: [pageWidth, pageHeight], margins: { top: marginT, bottom: marginB, left: marginL, right: marginR } });
        curY = drawTableHeader(marginT + 4);
      }

      doc.save();
      doc.lineWidth(0.55).strokeColor('#000000');

      if (shadeHolidays) {
        for (let d = 1; d <= 31; d++) {
          const dx = xDaysStart + (d - 1) * colDayW;
          const val = row.dayMap[d];
          const isInactive = d > input.daysInMonth;
          const isHol = Boolean(input.holidays?.[d]?.is_holiday) || val === 'LIBUR';
          if (isInactive || isHol) {
            doc.rect(dx, curY, colDayW, rowH).fill('#E2E8F0');
          }
        }
      }

      doc.rect(marginL, curY, tableW, rowH).stroke();
      doc.moveTo(xNis, curY).lineTo(xNis, curY + rowH).stroke();
      doc.moveTo(xName, curY).lineTo(xName, curY + rowH).stroke();
      doc.moveTo(xDaysStart, curY).lineTo(xDaysStart, curY + rowH).stroke();
      if (showTotals) doc.moveTo(xSumStart, curY).lineTo(xSumStart, curY + rowH).stroke();

      for (let d = 1; d < 31; d++) {
        const dx = xDaysStart + d * colDayW;
        doc.moveTo(dx, curY).lineTo(dx, curY + rowH).stroke();
      }
      if (showTotals) {
        for (let s = 1; s < 4; s++) {
          const sx = xSumStart + s * colSumW;
          doc.moveTo(sx, curY).lineTo(sx, curY + rowH).stroke();
        }
      }

      const textTopOffset = Math.max(1.5, (rowH - layoutPlan.fontSizePt) / 2);
      doc.font('Times-Roman').fontSize(layoutPlan.fontSizePt).fillColor('#000000');
      doc.text(String(idx + 1), xNoAbs, curY + textTopOffset, { width: colNoAbsW, align: 'center', lineBreak: false });
      doc.text(row.nis, xNis, curY + textTopOffset, { width: colNisW, align: 'center', lineBreak: false });
      doc.text(row.full_name, xName + 4, curY + textTopOffset, {
        width: colNameW - 7,
        align: 'left',
        ellipsis: true,
        lineBreak: false,
      });

      doc.font('Helvetica').fontSize(Math.max(6.2, layoutPlan.fontSizePt - 0.6));
      for (let d = 1; d <= 31; d++) {
        if (d > input.daysInMonth) continue;
        const dx = xDaysStart + (d - 1) * colDayW;
        const val = row.dayMap[d];
        const isHol = Boolean(input.holidays?.[d]?.is_holiday) || val === 'LIBUR';
        const mark = isHol ? 'L' : val || '';
        if (mark) {
          doc.fillColor(mark === 'A' ? '#B91C1C' : mark === 'S' ? '#B45309' : mark === 'I' ? '#0369A1' : mark === 'L' ? '#64748B' : '#0F172A');
          doc.text(mark, dx, curY + textTopOffset + 0.2, { width: colDayW, align: 'center', lineBreak: false });
        }
      }

      if (showTotals && (anyMonthActivity || row.hadir > 0 || row.sakit > 0 || row.izin > 0 || row.alpha > 0)) {
        doc.fillColor('#000000').font('Helvetica-Bold').fontSize(Math.max(6.4, layoutPlan.fontSizePt - 0.4));
        doc.text(String(row.hadir), xSumStart, curY + textTopOffset, { width: colSumW, align: 'center', lineBreak: false });
        doc.text(String(row.sakit), xSumStart + colSumW, curY + textTopOffset, { width: colSumW, align: 'center', lineBreak: false });
        doc.text(String(row.izin), xSumStart + 2 * colSumW, curY + textTopOffset, { width: colSumW, align: 'center', lineBreak: false });
        doc.text(String(row.alpha), xSumStart + 3 * colSumW, curY + textTopOffset, { width: colSumW, align: 'center', lineBreak: false });
      }

      doc.restore();
      curY += rowH;
    });

    if (showSignatures) {
      if (curY + 62 > pageHeight - marginB) {
        doc.addPage({ size: [pageWidth, pageHeight], margins: { top: marginT, bottom: marginB, left: marginL, right: marginR } });
        curY = marginT + 14;
      }
      const sigY = curY + 8;
      const leftSigX = marginL + 95;
      const rightSigX = pageWidth - marginR - 210;

      const rawHeadmasterName = (settings.signer_name || 'Sukaesih, S.Pd').trim();
      const commaIdx = rawHeadmasterName.indexOf(',');
      const headmasterName =
        commaIdx >= 0
          ? `${rawHeadmasterName.slice(0, commaIdx).toUpperCase()}, ${rawHeadmasterName.slice(commaIdx + 1).trim()}`
          : rawHeadmasterName.toUpperCase();
      const headmasterNip = settings.signer_nip || '197504081998032003';
      const cityName = settings.city_name || 'Jakarta';

      const rawTeacher = (input.homeroomTeacher || '').trim();
      const isPlaceholderTeacher = !rawTeacher || /^wali kelas\s+/i.test(rawTeacher);
      const teacherName = isPlaceholderTeacher ? '..................................................' : rawTeacher;
      const teacherNip = (input.homeroomNip || '').trim();

      doc.font('Helvetica').fontSize(8).fillColor('#000000');
      doc.text('Mengetahui,', leftSigX, sigY, { lineBreak: false });
      doc.text('Kepala Sekolah', leftSigX, sigY + 10, { lineBreak: false });
      doc.font('Helvetica-Bold').text(headmasterName, leftSigX, sigY + 38, { underline: true, lineBreak: false });
      doc.font('Helvetica').text(`NIP. ${headmasterNip}`, leftSigX, sigY + 49, { lineBreak: false });

      const dateRight = anyMonthActivity
        ? `${cityName}, ${input.daysInMonth} ${formatIndonesianMonthYear(input.year, input.month)}`
        : `${cityName}, .............................`;
      doc.text(dateRight, rightSigX, sigY, { lineBreak: false });
      doc.text('Wali Kelas', rightSigX, sigY + 10, { lineBreak: false });
      doc.font(isPlaceholderTeacher ? 'Helvetica' : 'Helvetica-Bold').text(teacherName, rightSigX, sigY + 38, { lineBreak: false });
      doc.font('Helvetica').text(teacherNip ? `NIP. ${teacherNip}` : 'NIP.', rightSigX, sigY + 49, { lineBreak: false });
    }

    doc.end();
  });
}

export async function generateSubjectAttendancePdf(
  input: {
    subjectName: string;
    className: string;
    teacherName: string;
    academicYearName: string;
    semester: string;
    periodLabel: string;
    sessions: Array<{ id: number; session_date: string; teaching_hour: string; topic: string | null }>;
    rows: Array<{
      nis: string;
      full_name: string;
      sessionMap: Record<number, 'H' | 'S' | 'I' | 'A' | null>;
      totalMeetings: number;
      hadir: number;
      sakit: number;
      izin: number;
      alpha: number;
      attendanceRate: number;
    }>;
  },
  settings: Record<string, string>,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const pageWidth = F4_LANDSCAPE_PT.widthPt;
    const pageHeight = F4_LANDSCAPE_PT.heightPt;
    const margin = 24;
    const tableW = pageWidth - margin * 2;

    const doc = new PDFDocument({
      size: [pageWidth, pageHeight],
      margins: { top: margin, bottom: margin, left: margin, right: margin },
      info: {
        Title: `Daftar Hadir Mapel ${input.subjectName} - Kelas ${input.className}`,
        Author: settings.school_name || 'SD NEGERI DURI KOSAMBI 04 PAGI',
      },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const visibleSessions = input.sessions.slice(0, 16);
    const colNoW = 24;
    const colNisW = 44;
    const colMeetW = 44;
    const colHsaW = 22;
    const colPctW = 40;
    const fixedSummaryW = colMeetW + colHsaW * 4 + colPctW;
    const sessionColW = visibleSessions.length > 0 ? Math.min(34, Math.max(20, (tableW - 260 - fixedSummaryW) / visibleSessions.length)) : 0;
    const colNameW = Math.max(140, tableW - colNoW - colNisW - fixedSummaryW - visibleSessions.length * sessionColW);

    const drawHeader = (y: number): number => {
      doc.save();
      const h = 26;
      doc.rect(margin, y, tableW, h).fillAndStroke('#0B4EA2', '#000000');
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(7.5);
      let x = margin;
      const cells = [
        { label: 'No', w: colNoW },
        { label: 'NIS', w: colNisW },
        { label: 'Nama Siswa', w: colNameW },
        ...visibleSessions.map((s) => ({ label: `${s.session_date.slice(8, 10)}/${s.session_date.slice(5, 7)}`, w: sessionColW })),
        { label: 'Tatap Muka', w: colMeetW },
        { label: 'H', w: colHsaW },
        { label: 'S', w: colHsaW },
        { label: 'I', w: colHsaW },
        { label: 'A', w: colHsaW },
        { label: '%', w: colPctW },
      ];
      cells.forEach((c) => {
        doc.text(c.label, x + 2, y + 9, { width: c.w - 4, align: 'center', lineBreak: false });
        x += c.w;
      });
      doc.restore();
      return y + h;
    };

    doc.font('Times-Bold').fontSize(14).text(`DAFTAR HADIR MATA PELAJARAN : ${input.subjectName.toUpperCase()}`, margin, margin, {
      width: tableW,
      align: 'center',
    });
    doc.font('Times-Roman').fontSize(10.5).text(
      `${settings.school_name || 'SD NEGERI DURI KOSAMBI 04 PAGI'} · Kelas ${input.className} · Guru: ${input.teacherName} · ${input.periodLabel} · Semester ${input.semester} (${input.academicYearName})`,
      margin,
      margin + 18,
      { width: tableW, align: 'center' },
    );

    const plan = computeF4LandscapeLayoutScale({
      rowCount: input.rows.length,
      titleBlockPt: 46,
      headerRowPt: 26,
      signatureBlockPt: 60,
    });
    let curY = drawHeader(margin + 42);
    const rowH = plan.rowHeightPt;

    input.rows.forEach((r, idx) => {
      if (curY + rowH > pageHeight - margin - 60) {
        doc.addPage({ size: [pageWidth, pageHeight], margins: { top: margin, bottom: margin, left: margin, right: margin } });
        curY = drawHeader(margin);
      }
      doc.save();
      doc.lineWidth(0.55).rect(margin, curY, tableW, rowH).stroke('#000000');
      let x = margin;
      const rowCells = [
        { txt: String(idx + 1), w: colNoW, align: 'center' as const },
        { txt: r.nis, w: colNisW, align: 'center' as const },
        { txt: r.full_name, w: colNameW, align: 'left' as const },
        ...visibleSessions.map((s) => ({ txt: r.sessionMap[s.id] || '-', w: sessionColW, align: 'center' as const })),
        { txt: String(r.totalMeetings), w: colMeetW, align: 'center' as const },
        { txt: String(r.hadir), w: colHsaW, align: 'center' as const },
        { txt: String(r.sakit), w: colHsaW, align: 'center' as const },
        { txt: String(r.izin), w: colHsaW, align: 'center' as const },
        { txt: String(r.alpha), w: colHsaW, align: 'center' as const },
        { txt: `${r.attendanceRate}%`, w: colPctW, align: 'center' as const },
      ];
      doc.font('Helvetica').fontSize(plan.fontSizePt).fillColor('#000000');
      rowCells.forEach((c, i) => {
        if (i > 0) doc.moveTo(x, curY).lineTo(x, curY + rowH).stroke('#000000');
        doc.text(c.txt, x + 3, curY + Math.max(1.5, (rowH - plan.fontSizePt) / 2), {
          width: c.w - 6,
          align: c.align,
          ellipsis: true,
          lineBreak: false,
        });
        x += c.w;
      });
      doc.restore();
      curY += rowH;
    });

    const sigY = curY + 12;
    if (sigY + 48 <= pageHeight - margin) {
      doc.font('Helvetica').fontSize(8.5).text(`${settings.city_name || 'Jakarta'}, ${formatTanggalIndonesia(new Date().toISOString().slice(0, 10))}`, pageWidth - margin - 180, sigY);
      doc.text('Guru Mata Pelajaran', pageWidth - margin - 180, sigY + 11);
      doc.font('Helvetica-Bold').text(input.teacherName || '....................', pageWidth - margin - 180, sigY + 38);
    }

    doc.end();
  });
}

export async function generateCustomAttendancePdf(
  sheet: {
    title: string;
    activity_type: string;
    activity_date: string;
    location: string | null;
    subject_name: string | null;
    examiner_name: string | null;
    semester: string;
    columns: CustomAttendanceColumn[];
    rows: Array<Record<string, string>>;
  },
  settings: Record<string, string>,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const pageWidth = F4_LANDSCAPE_PT.widthPt;
    const pageHeight = F4_LANDSCAPE_PT.heightPt;
    const margin = 24;
    const tableW = pageWidth - margin * 2;

    const doc = new PDFDocument({
      size: [pageWidth, pageHeight],
      margins: { top: margin, bottom: margin, left: margin, right: margin },
      info: {
        Title: sheet.title,
        Author: settings.school_name || 'SD NEGERI DURI KOSAMBI 04 PAGI',
      },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const noW = 28;
    const remainW = tableW - noW;
    const totalPct = sheet.columns.reduce((acc, c) => acc + (c.widthPercent || 15), 0) || 100;
    const colWidths = sheet.columns.map((c) => ((c.widthPercent || 15) / totalPct) * remainW);

    const drawHeader = (y: number): number => {
      const h = 24;
      doc.save();
      doc.rect(margin, y, tableW, h).fillAndStroke('#0B4EA2', '#000000');
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(8);
      let x = margin;
      doc.text('No', x + 2, y + 7.5, { width: noW - 4, align: 'center', lineBreak: false });
      x += noW;
      sheet.columns.forEach((c, i) => {
        doc.moveTo(x, y).lineTo(x, y + h).stroke('#000000');
        doc.text(c.label, x + 4, y + 7.5, { width: colWidths[i] - 8, align: 'center', lineBreak: false });
        x += colWidths[i];
      });
      doc.restore();
      return y + h;
    };

    doc.font('Times-Bold').fontSize(14).text(sheet.title.toUpperCase(), margin, margin, { width: tableW, align: 'center' });
    const meta = [
      settings.school_name || 'SD NEGERI DURI KOSAMBI 04 PAGI',
      `Tanggal: ${formatTanggalIndonesia(sheet.activity_date)}`,
      sheet.subject_name ? `Mapel: ${sheet.subject_name}` : '',
      sheet.location ? `Ruang: ${sheet.location}` : '',
      sheet.examiner_name ? `Pengawas: ${sheet.examiner_name}` : '',
    ].filter(Boolean);
    doc.font('Times-Roman').fontSize(10).text(meta.join(' · '), margin, margin + 18, { width: tableW, align: 'center' });

    const hasSigCol = sheet.columns.some((c) => c.sourceField === 'signature');
    const rowH = hasSigCol ? 19 : 14;
    let curY = drawHeader(margin + 42);

    sheet.rows.forEach((r, idx) => {
      if (curY + rowH > pageHeight - margin - 56) {
        doc.addPage({ size: [pageWidth, pageHeight], margins: { top: margin, bottom: margin, left: margin, right: margin } });
        curY = drawHeader(margin);
      }
      doc.save();
      doc.lineWidth(0.55).rect(margin, curY, tableW, rowH).stroke('#000000');
      let x = margin;
      doc.font('Helvetica').fontSize(8).fillColor('#000000');
      doc.text(String(idx + 1), x + 2, curY + Math.max(3, (rowH - 8) / 2), { width: noW - 4, align: 'center', lineBreak: false });
      x += noW;
      sheet.columns.forEach((c, i) => {
        doc.moveTo(x, curY).lineTo(x, curY + rowH).stroke('#000000');
        const val = r[c.key] ?? '';
        doc.text(val, x + 4, curY + Math.max(3, (rowH - 8) / 2), {
          width: colWidths[i] - 8,
          align: c.align || 'left',
          ellipsis: true,
          lineBreak: false,
        });
        x += colWidths[i];
      });
      doc.restore();
      curY += rowH;
    });

    if (curY + 52 <= pageHeight - margin) {
      const sigY = curY + 10;
      const rightX = pageWidth - margin - 190;
      doc.font('Helvetica').fontSize(8.5).text(`${settings.city_name || 'Jakarta'}, ${formatTanggalIndonesia(sheet.activity_date)}`, rightX, sigY);
      doc.text(sheet.examiner_name ? 'Pengawas / Penanggung Jawab' : 'Kepala Sekolah', rightX, sigY + 10);
      doc.font('Helvetica-Bold').text(sheet.examiner_name || settings.signer_name || 'Sukaesih, S.Pd.', rightX, sigY + 36);
    }

    doc.end();
  });
}

export async function generateIndividualOrSemesterPdf(
  params: {
    title: string;
    subtitle: string;
    headers: string[];
    rows: Array<Array<string | number>>;
  },
  settings: Record<string, string>,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const pageWidth = F4_LANDSCAPE_PT.widthPt;
    const pageHeight = F4_LANDSCAPE_PT.heightPt;
    const margin = 24;
    const tableW = pageWidth - margin * 2;

    const doc = new PDFDocument({
      size: [pageWidth, pageHeight],
      margins: { top: margin, bottom: margin, left: margin, right: margin },
      info: { Title: params.title, Author: settings.school_name || 'SD NEGERI DURI KOSAMBI 04 PAGI' },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const weights = params.headers.map((_h, i) => (i === 0 ? 0.6 : i === 1 || i === 2 ? 2.4 : 1.0));
    const totalW = weights.reduce((a, b) => a + b, 0) || 1;
    const colWidths = weights.map((w) => (w / totalW) * tableW);

    const drawHeader = (y: number): number => {
      const h = 22;
      doc.save();
      doc.rect(margin, y, tableW, h).fillAndStroke('#0B4EA2', '#000000');
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(8);
      let x = margin;
      params.headers.forEach((lbl, i) => {
        if (i > 0) doc.moveTo(x, y).lineTo(x, y + h).stroke('#000000');
        doc.text(lbl, x + 3, y + 7, { width: colWidths[i] - 6, align: 'center', lineBreak: false });
        x += colWidths[i];
      });
      doc.restore();
      return y + h;
    };

    doc.font('Times-Bold').fontSize(14).text(params.title.toUpperCase(), margin, margin, { width: tableW, align: 'center' });
    doc.font('Times-Roman').fontSize(10).text(`${settings.school_name || 'SD NEGERI DURI KOSAMBI 04 PAGI'} · ${params.subtitle}`, margin, margin + 18, {
      width: tableW,
      align: 'center',
    });

    let curY = drawHeader(margin + 42);
    const rowH = 14.5;

    params.rows.forEach((r) => {
      if (curY + rowH > pageHeight - margin - 40) {
        doc.addPage({ size: [pageWidth, pageHeight], margins: { top: margin, bottom: margin, left: margin, right: margin } });
        curY = drawHeader(margin);
      }
      doc.save();
      doc.lineWidth(0.5).rect(margin, curY, tableW, rowH).stroke('#000000');
      let x = margin;
      doc.font('Helvetica').fontSize(8).fillColor('#000000');
      r.forEach((val, i) => {
        if (i > 0) doc.moveTo(x, curY).lineTo(x, curY + rowH).stroke('#000000');
        doc.text(String(val ?? ''), x + 4, curY + 3.2, {
          width: colWidths[i] - 8,
          align: i === 1 || i === 2 ? 'left' : 'center',
          ellipsis: true,
          lineBreak: false,
        });
        x += colWidths[i];
      });
      doc.restore();
      curY += rowH;
    });

    doc.end();
  });
}
