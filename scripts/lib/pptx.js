import fs from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';
import { inspectKeynote, isKeynoteFile, writeNotesToKeynote } from './keynote.js';

function decodeXmlEntities(str) {
  return str
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, '&');
}

function encodeXmlEntities(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function parseRels(xml) {
  const map = new Map();
  if (!xml) return map;
  const relRegex = /<Relationship\b[^>]*>/g;
  let match;
  while ((match = relRegex.exec(xml)) !== null) {
    const tag = match[0];
    const id = /\bId="([^"]+)"/.exec(tag)?.[1];
    const type = /\bType="([^"]+)"/.exec(tag)?.[1];
    const target = /\bTarget="([^"]+)"/.exec(tag)?.[1];
    if (id && target) {
      map.set(id, { id, type: type || '', target });
    }
  }
  return map;
}

function resolvePptPath(baseFile, target) {
  if (target.startsWith('/')) {
    return target.slice(1);
  }
  const dir = path.posix.dirname(baseFile);
  return path.posix.normalize(path.posix.join(dir, target));
}

function extractParagraphsFromXml(xmlFragment) {
  const paragraphs = [];
  const pRegex = /<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g;
  let pMatch;
  while ((pMatch = pRegex.exec(xmlFragment)) !== null) {
    const pContent = pMatch[1];
    const parts = [];
    const tokenRegex = /<a:t\b[^>]*>([\s\S]*?)<\/a:t>|<a:br\b[^>]*\/>|<a:tab\b[^>]*\/>/g;
    let tMatch;
    while ((tMatch = tokenRegex.exec(pContent)) !== null) {
      if (tMatch[1] !== undefined) {
        parts.push(decodeXmlEntities(tMatch[1]));
      } else if (tMatch[0].startsWith('<a:br')) {
        parts.push('\n');
      } else if (tMatch[0].startsWith('<a:tab')) {
        parts.push(' ');
      }
    }
    const line = parts.join('').replace(/\r\n/g, '\n');
    paragraphs.push(line);
  }
  return paragraphs;
}

function extractSlideInfo(slideXml) {
  let title = '';
  const allLines = [];
  const spRegex = /<p:sp\b[^>]*>([\s\S]*?)<\/p:sp>/g;
  let spMatch;
  while ((spMatch = spRegex.exec(slideXml)) !== null) {
    const sp = spMatch[1];
    const isTitle = /<p:ph\b[^>]*\btype="(?:title|ctrTitle)"/.test(sp);
    const isSlideNum = /<p:ph\b[^>]*\btype="(?:sldNum|ftr|dt)"/.test(sp);
    if (isSlideNum) continue;

    const lines = extractParagraphsFromXml(sp)
      .map((l) => l.trim())
      .filter(Boolean);

    if (isTitle && !title && lines.length > 0) {
      title = lines.join(' ');
    }
    allLines.push(...lines);
  }

  if (!title && allLines.length > 0) {
    title = allLines[0];
  }

  const snippet = allLines
    .join(' / ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);

  return {
    title: title.replace(/\s+/g, ' ').trim().slice(0, 80),
    snippet,
  };
}

function extractNotesText(notesXml) {
  if (!notesXml) return '';
  const spRegex = /<p:sp\b[^>]*>([\s\S]*?)<\/p:sp>/g;
  const bodyBlocks = [];
  const fallbackBlocks = [];

  let spMatch;
  while ((spMatch = spRegex.exec(notesXml)) !== null) {
    const sp = spMatch[1];
    const isBody = /<p:ph\b[^>]*\btype="body"/.test(sp);
    const isMeta = /<p:ph\b[^>]*\btype="(?:sldNum|sldImg|hdr|ftr|dt)"/.test(sp);
    if (isMeta) continue;

    const lines = extractParagraphsFromXml(sp);
    const text = lines.join('\n').trim();
    if (!text) continue;

    if (isBody) {
      bodyBlocks.push(text);
    } else {
      fallbackBlocks.push(text);
    }
  }

  const chosen = bodyBlocks.length > 0 ? bodyBlocks : fallbackBlocks;
  return chosen.join('\n\n').trim();
}

/**
 * Inspects a .pptx file and returns ordered slides with titles, snippets, and speaker notes.
 */
export async function inspectPptx(pptxPath) {
  if (isKeynoteFile(pptxPath)) {
    return inspectKeynote(pptxPath);
  }
  const buffer = await fs.readFile(pptxPath);
  const zip = await JSZip.loadAsync(buffer);

  const presXml = await zip.file('ppt/presentation.xml')?.async('string');
  const presRelsXml = await zip.file('ppt/_rels/presentation.xml.rels')?.async('string');

  if (!presXml || !presRelsXml) {
    throw new Error(`無效的 PPTX 檔案（缺少 presentation.xml）：${pptxPath}`);
  }

  const presRels = parseRels(presRelsXml);
  const slideEntries = [];

  const sldIdLstMatch = /<p:sldIdLst\b[^>]*>([\s\S]*?)<\/p:sldIdLst>/.exec(presXml);
  if (sldIdLstMatch) {
    const sldIdRegex = /<p:sldId\b[^>]*\br:id="([^"]+)"[^>]*\/?>/g;
    let m;
    while ((m = sldIdRegex.exec(sldIdLstMatch[1])) !== null) {
      const rel = presRels.get(m[1]);
      if (rel) {
        slideEntries.push(resolvePptPath('ppt/presentation.xml', rel.target));
      }
    }
  }

  if (slideEntries.length === 0) {
    // Fallback: natural sort ppt/slides/slide*.xml
    const fallback = Object.keys(zip.files)
      .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
      .sort((a, b) => {
        const na = parseInt(a.match(/slide(\d+)\.xml/)[1], 10);
        const nb = parseInt(b.match(/slide(\d+)\.xml/)[1], 10);
        return na - nb;
      });
    slideEntries.push(...fallback);
  }

  const slides = [];
  for (let i = 0; i < slideEntries.length; i++) {
    const slidePath = slideEntries[i];
    const slideXml = await zip.file(slidePath)?.async('string');
    const info = slideXml ? extractSlideInfo(slideXml) : { title: '', snippet: '' };

    const slideFileName = path.posix.basename(slidePath);
    const slideRelsPath = `ppt/slides/_rels/${slideFileName}.rels`;
    const slideRelsXml = await zip.file(slideRelsPath)?.async('string');
    const slideRels = parseRels(slideRelsXml);

    let notesPath = null;
    for (const rel of slideRels.values()) {
      if (rel.type.endsWith('/notesSlide')) {
        notesPath = resolvePptPath(slidePath, rel.target);
        break;
      }
    }

    let notes = '';
    if (notesPath) {
      const notesXml = await zip.file(notesPath)?.async('string');
      notes = extractNotesText(notesXml);
    }

    slides.push({
      index: i + 1,
      slidePath,
      notesPath,
      title: info.title || `第 ${i + 1} 頁`,
      snippet: info.snippet,
      notes,
    });
  }

  return slides;
}

function buildParagraphsXml(text) {
  const lines = (text || '').replace(/\r\n/g, '\n').split('\n');
  if (lines.length === 0) {
    return '<a:p><a:endParaRPr lang="zh-TW"/></a:p>';
  }
  return lines
    .map((line) => {
      if (!line) {
        return '<a:p><a:endParaRPr lang="zh-TW"/></a:p>';
      }
      return `<a:p><a:r><a:rPr lang="zh-TW" dirty="0"/><a:t>${encodeXmlEntities(line)}</a:t></a:r></a:p>`;
    })
    .join('');
}

function replaceNotesBodyXml(notesXml, newText) {
  const paragraphsXml = buildParagraphsXml(newText);
  const spRegex = /<p:sp\b[^>]*>[\s\S]*?<\/p:sp>/g;
  let replaced = false;

  const updated = notesXml.replace(spRegex, (spBlock) => {
    if (replaced) return spBlock;
    if (!/<p:ph\b[^>]*\btype="body"/.test(spBlock)) return spBlock;

    const txBodyRegex = /(<p:txBody\b[^>]*>)([\s\S]*?)(<\/p:txBody>)/;
    if (!txBodyRegex.test(spBlock)) return spBlock;

    replaced = true;
    return spBlock.replace(txBodyRegex, (_, open, inner, close) => {
      const bodyPr = /<a:bodyPr\b[^>]*\/>|<a:bodyPr\b[^>]*>[\s\S]*?<\/a:bodyPr>/.exec(inner)?.[0] || '<a:bodyPr/>';
      const lstStyle = /<a:lstStyle\b[^>]*\/>|<a:lstStyle\b[^>]*>[\s\S]*?<\/a:lstStyle>/.exec(inner)?.[0] || '<a:lstStyle/>';
      return `${open}${bodyPr}${lstStyle}${paragraphsXml}${close}`;
    });
  });

  return { updated, replaced };
}

function createMinimalNotesSlideXml(text) {
  const paragraphsXml = buildParagraphsXml(text);
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Slide Image Placeholder 1"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr>
        <p:spPr/>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="Notes Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>
        <p:spPr/>
        <p:txBody><a:bodyPr/><a:lstStyle/>${paragraphsXml}</p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
</p:notes>`;
}

/**
 * Writes speaker notes back into a .pptx file (preserving everything else intact).
 * @param {string} pptxPath
 * @param {Map<number, string> | Array<{index: number, text: string}>} notesInput
 * @param {string} [outputPath] Defaults to overwriting pptxPath
 */
export async function writeNotesToPptx(pptxPath, notesInput, outputPath = pptxPath) {
  if (isKeynoteFile(pptxPath)) {
    return writeNotesToKeynote(pptxPath, notesInput);
  }
  const notesMap = new Map();
  if (notesInput instanceof Map) {
    for (const [k, v] of notesInput.entries()) notesMap.set(Number(k), String(v ?? ''));
  } else if (Array.isArray(notesInput)) {
    for (const item of notesInput) notesMap.set(Number(item.index), String(item.text ?? ''));
  }

  const slides = await inspectPptx(pptxPath);
  const buffer = await fs.readFile(pptxPath);
  const zip = await JSZip.loadAsync(buffer);

  let contentTypesXml = await zip.file('[Content_Types].xml')?.async('string');

  // Find highest existing notesSlide number
  let maxNotesNum = 0;
  for (const key of Object.keys(zip.files)) {
    const m = /^ppt\/notesSlides\/notesSlide(\d+)\.xml$/.exec(key);
    if (m) maxNotesNum = Math.max(maxNotesNum, parseInt(m[1], 10));
  }

  let updatedCount = 0;

  for (const slide of slides) {
    if (!notesMap.has(slide.index)) continue;
    const newText = notesMap.get(slide.index);

    if (slide.notesPath && zip.file(slide.notesPath)) {
      const existingXml = await zip.file(slide.notesPath).async('string');
      const { updated, replaced } = replaceNotesBodyXml(existingXml, newText);
      if (replaced) {
        zip.file(slide.notesPath, updated);
        updatedCount++;
        continue;
      }
    }

    // Create a new notesSlide for this slide
    maxNotesNum++;
    const newNotesPath = `ppt/notesSlides/notesSlide${maxNotesNum}.xml`;
    const newNotesRelsPath = `ppt/notesSlides/_rels/notesSlide${maxNotesNum}.xml.rels`;
    const slideFileName = path.posix.basename(slide.slidePath);

    zip.file(newNotesPath, createMinimalNotesSlideXml(newText));
    zip.file(
      newNotesRelsPath,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="../slides/${slideFileName}"/>
</Relationships>`
    );

    // Link from slideN.xml.rels
    const slideRelsPath = `ppt/slides/_rels/${slideFileName}.rels`;
    let slideRelsXml = await zip.file(slideRelsPath)?.async('string');
    if (!slideRelsXml) {
      slideRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>`;
    }
    const existingIds = new Set([...slideRelsXml.matchAll(/\bId="(rId\d+)"/g)].map((m) => m[1]));
    let nextIdNum = 1;
    while (existingIds.has(`rId${nextIdNum}`)) nextIdNum++;
    const relTag = `<Relationship Id="rId${nextIdNum}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${maxNotesNum}.xml"/>`;
    slideRelsXml = slideRelsXml.replace('</Relationships>', `${relTag}</Relationships>`);
    zip.file(slideRelsPath, slideRelsXml);

    // Register in [Content_Types].xml
    if (contentTypesXml && !contentTypesXml.includes(`/ppt/notesSlides/notesSlide${maxNotesNum}.xml`)) {
      const overrideTag = `<Override PartName="/ppt/notesSlides/notesSlide${maxNotesNum}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>`;
      contentTypesXml = contentTypesXml.replace('</Types>', `${overrideTag}</Types>`);
    }
    updatedCount++;
  }

  if (contentTypesXml) {
    zip.file('[Content_Types].xml', contentTypesXml);
  }

  const outBuf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  await fs.mkdir(path.dirname(path.resolve(outputPath)), { recursive: true });
  await fs.writeFile(outputPath, outBuf);

  return { updatedCount, outputPath };
}
