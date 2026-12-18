/**
 * Parser robusto para el formato estándar FIEBDC-3 (.bc3)
 * Soporta codificaciones UTF-8, Windows-1252 (ANSI) y CP850 (MS-DOS / Presto antiguo).
 */

const CP850_MAP = {
  0x80: 'Ç', 0x81: 'ü', 0x82: 'é', 0x83: 'â', 0x84: 'ä', 0x85: 'à', 0x86: 'å', 0x87: 'ç',
  0x88: 'ê', 0x89: 'ë', 0x8A: 'è', 0x8B: 'ï', 0x8C: 'î', 0x8D: 'ì', 0x8E: 'Ä', 0x8F: 'Å',
  0x90: 'É', 0x91: 'æ', 0x92: 'Æ', 0x93: 'ô', 0x94: 'ö', 0x95: 'ò', 0x96: 'û', 0x97: 'ù',
  0x98: 'ÿ', 0x99: 'Ö', 0x9A: 'Ü', 0x9B: 'ø', 0x9C: '£', 0x9D: 'Ø', 0x9E: '×', 0x9F: 'ƒ',
  0xA0: 'á', 0xA1: 'í', 0xA2: 'ó', 0xA3: 'ú', 0xA4: 'ñ', 0xA5: 'Ñ', 0xA6: 'ª', 0xA7: 'º',
  0xA8: '¿', 0xA9: '®', 0xAA: '¬', 0xAB: '½', 0xAC: '¼', 0xAD: '¡', 0xAE: '«', 0xAF: '»',
  0xB5: 'Á', 0xB6: 'Â', 0xB7: 'À', 0xB8: '©', 0xC6: 'ã', 0xC7: 'Ã', 0xD0: 'ð', 0xD1: 'Ð',
  0xD2: 'Ê', 0xD3: 'Ë', 0xD4: 'È', 0xD5: '€', 0xD6: 'Í', 0xD7: 'Î', 0xD8: 'Ï', 0xDE: 'Ì',
  0xE0: 'Ó', 0xE1: 'ß', 0xE2: 'Ô', 0xE3: 'Ò', 0xE4: 'õ', 0xE5: 'Õ', 0xE6: 'µ', 0xE7: 'þ',
  0xE8: 'Þ', 0xE9: 'Ú', 0xEA: 'Û', 0xEB: 'Ù', 0xEC: 'ý', 0xED: 'Ý', 0xF1: '±', 0xF5: '§',
  0xF8: '°', 0xFD: '²', 0xFE: '■'
};

function decodeCP850(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b < 0x80) {
      out += String.fromCharCode(b);
    } else {
      out += CP850_MAP[b] || String.fromCharCode(b);
    }
  }
  return out;
}

function decodeBuffer(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  // Inspeccionar primeros ~600 bytes buscando ~V|...|ANSI/850/UTF-8
  let asciiHead = '';
  const headLen = Math.min(bytes.length, 600);
  for (let i = 0; i < headLen; i++) {
    asciiHead += bytes[i] < 128 ? String.fromCharCode(bytes[i]) : '?';
  }
  const vMatch = asciiHead.match(/~V\|([^\r\n]+)/i);
  const vUpper = vMatch ? vMatch[1].toUpperCase() : '';

  if (vUpper.includes('|850|') || vUpper.includes('|850\\') || vUpper.includes('CP850')) {
    return decodeCP850(bytes);
  }
  if (vUpper.includes('UTF-8') || vUpper.includes('UTF8')) {
    return new TextDecoder('utf-8').decode(bytes);
  }
  // Intentar UTF-8 estricto primero si no dice ANSI explícitamente
  if (!vUpper.includes('ANSI') && !vUpper.includes('437')) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch (_) {
      // Fallback a Windows-1252
    }
  }
  return new TextDecoder('windows-1252').decode(bytes);
}

function parseNumber(val, fallback = 0) {
  if (val === undefined || val === null) return fallback;
  const s = String(val).trim().replace(',', '.');
  if (!s) return fallback;
  const n = Number(s);
  return Number.isFinite(n) ? n : fallback;
}

function splitRecords(text) {
  // Normalizar BOM si existe
  const clean = text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
  const lines = clean.split(/\r?\n/);
  const records = [];
  let current = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('~')) {
      if (current !== null) records.push(current);
      current = line;
    } else if (current !== null) {
      current += '\n' + line;
    }
  }
  if (current !== null) records.push(current);
  return records;
}

export function parseBC3(arrayBuffer, fileName = 'presupuesto.bc3') {
  const text = decodeBuffer(arrayBuffer);
  const rawRecords = splitRecords(text);

  const meta = {
    fileName,
    software: '',
    version: '',
    owner: '',
    date: '',
    currency: '€',
    decimals: {
      medicion: 2,
      precio: 2,
      importe: 2,
      rendimiento: 3
    }
  };

  /** @type {Map<string, any>} */
  const concepts = new Map();
  /** @type {Map<string, Array<{code: string, factor: number, yieldVal: number}>>} */
  const decompositions = new Map();
  /** @type {Map<string, string>} */
  const texts = new Map();
  /** @type {Map<string, any>} */
  const measurements = new Map();

  let rootCode = null;
  const childCodes = new Set();

  for (const rec of rawRecords) {
    // Formato: ~TIPO|campo1|campo2|...
    const pipeIdx = rec.indexOf('|');
    if (pipeIdx === -1) continue;
    const type = rec.slice(1, pipeIdx).trim().toUpperCase();
    const fields = rec.slice(pipeIdx + 1).split('|');

    if (type === 'V') {
      meta.owner = (fields[0] || '').trim();
      meta.version = (fields[1] || '').trim();
      meta.software = (fields[2] || '').trim();
      const dateRaw = (fields[4] || '').trim();
      if (dateRaw) meta.date = dateRaw;
    } else if (type === 'K') {
      // ~K|dn\dd\ds\dr\di\dp\dc\dm\divisa|...
      // Buscar divisa en campos
      for (const f of fields) {
        const sub = f.split('\\');
        if (sub.length >= 9) {
          const dn = parseInt(sub[0], 10);
          const dd = parseInt(sub[1], 10);
          const di = parseInt(sub[4], 10);
          const dr = parseInt(sub[3], 10);
          if (!Number.isNaN(dn)) meta.decimals.medicion = Math.min(Math.max(dn, 0), 4);
          if (!Number.isNaN(dd)) meta.decimals.precio = Math.min(Math.max(dd, 0), 4);
          if (!Number.isNaN(di)) meta.decimals.importe = Math.min(Math.max(di, 0), 4);
          if (!Number.isNaN(dr)) meta.decimals.rendimiento = Math.min(Math.max(dr, 0), 4);
          const cur = (sub[8] || '').trim().toUpperCase();
          if (cur === 'EUR' || cur === '€') meta.currency = '€';
          else if (cur) meta.currency = cur;
        }
      }
    } else if (type === 'C') {
      const code = (fields[0] || '').trim();
      if (!code) continue;
      const unit = (fields[1] || '').trim();
      const summary = (fields[2] || '').trim();
      const priceParts = (fields[3] || '').split('\\');
      const price = parseNumber(priceParts[0], 0);
      const date = (fields[4] || '').trim();
      const cType = (fields[5] || '0').trim();

      if (code.endsWith('##') && !rootCode) {
        rootCode = code;
      }

      concepts.set(code, {
        code,
        unit,
        summary,
        price,
        date,
        type: cType,
        isRoot: code.endsWith('##'),
        isChapter: code.endsWith('#') && !code.endsWith('##')
      });
    } else if (type === 'D') {
      const parentCode = (fields[0] || '').trim();
      if (!parentCode) continue;
      const list = decompositions.get(parentCode) || [];
      // Los hijos suelen estar en fields[1], aunque si hay más bloques separados por | los recorremos
      for (let fi = 1; fi < fields.length; fi++) {
        const rawChildren = fields[fi];
        if (!rawChildren || !rawChildren.trim()) continue;
        const parts = rawChildren.split('\\');
        for (let i = 0; i < parts.length; i += 3) {
          const childCode = (parts[i] || '').trim();
          if (!childCode) continue;
          const factor = parts[i + 1] !== undefined && parts[i + 1].trim() !== ''
            ? parseNumber(parts[i + 1], 1)
            : 1;
          const yieldVal = parts[i + 2] !== undefined && parts[i + 2].trim() !== ''
            ? parseNumber(parts[i + 2], 1)
            : 1;
          list.push({ code: childCode, factor, yieldVal });
          childCodes.add(childCode);
        }
      }
      decompositions.set(parentCode, list);
    } else if (type === 'T') {
      const code = (fields[0] || '').trim();
      if (!code) continue;
      // Unir el resto de campos por si el texto contenía algún '|'
      const fullText = fields.slice(1).join('|').replace(/\|\s*$/, '').trim();
      if (fullText) {
        texts.set(code, fullText);
      }
    } else if (type === 'M') {
      // ~M|[PADRE\]HIJO|POSICION|MEDICION_TOTAL|TIPO\COMENTARIO\UDS\LARGO\ANCHO\ALTO\...|ETIQUETA|
      const rawRel = (fields[0] || '').trim();
      if (!rawRel) continue;
      let parent = '';
      let child = rawRel;
      if (rawRel.includes('\\')) {
        const idx = rawRel.indexOf('\\');
        parent = rawRel.slice(0, idx).trim();
        child = rawRel.slice(idx + 1).trim();
      }
      const key = parent ? `${parent}\\${child}` : child;
      const total = parseNumber(fields[2], 0);
      const rawLines = (fields[3] || '').split('\\');
      const lines = [];

      for (let i = 0; i < rawLines.length; i += 6) {
        // Evitar último elemento vacío tras barra invertida final
        if (i === rawLines.length - 1 && rawLines[i].trim() === '') break;
        const lineType = (rawLines[i] || '').trim();
        const comment = (rawLines[i + 1] || '').trim();
        const udsRaw = (rawLines[i + 2] || '').trim();
        const lenRaw = (rawLines[i + 3] || '').trim();
        const widRaw = (rawLines[i + 4] || '').trim();
        const heiRaw = (rawLines[i + 5] || '').trim();

        const hasDims = udsRaw !== '' || lenRaw !== '' || widRaw !== '' || heiRaw !== '';
        let partial = null;
        if (hasDims && lineType !== '1' && lineType !== '2') {
          const u = udsRaw !== '' ? parseNumber(udsRaw, 1) : 1;
          const l = lenRaw !== '' ? parseNumber(lenRaw, 1) : 1;
          const w = widRaw !== '' ? parseNumber(widRaw, 1) : 1;
          const h = heiRaw !== '' ? parseNumber(heiRaw, 1) : 1;
          partial = u * l * w * h;
        }

        if (comment || hasDims || lineType) {
          lines.push({
            type: lineType,
            comment,
            uds: udsRaw,
            length: lenRaw,
            width: widRaw,
            height: heiRaw,
            partial
          });
        }
      }

      measurements.set(key, {
        parent,
        child,
        total,
        lines
      });
    }
  }

  // Determinar nodo raíz si no había ##
  if (!rootCode) {
    for (const [code] of decompositions) {
      if (!childCodes.has(code)) {
        rootCode = code;
        break;
      }
    }
  }
  if (!rootCode && concepts.size > 0) {
    rootCode = concepts.keys().next().value;
  }

  // Calcular precios efectivos de capítulos y partidas descompuestas
  const computedPriceCache = new Map();
  function getEffectivePrice(code, visited = new Set()) {
    if (computedPriceCache.has(code)) return computedPriceCache.get(code);
    if (visited.has(code)) return 0;

    const concept = concepts.get(code);
    const basePrice = concept ? concept.price : 0;
    const children = decompositions.get(code);

    if (!children || children.length === 0) {
      computedPriceCache.set(code, basePrice);
      return basePrice;
    }

    // Si tiene precio explícito > 0 y no es raíz ni capítulo, lo respetamos;
    // para capítulos o conceptos con precio 0, sumamos sus hijos.
    if (basePrice > 0 && concept && !concept.isChapter && !concept.isRoot) {
      computedPriceCache.set(code, basePrice);
      return basePrice;
    }

    const nextVisited = new Set(visited);
    nextVisited.add(code);
    let sum = 0;
    let baseForPercent = 0;

    for (const ch of children) {
      if (ch.code.startsWith('%')) {
        // Porcentaje sobre el acumulado anterior
        sum += baseForPercent * (ch.yieldVal / 100) * ch.factor;
      } else {
        const chPrice = getEffectivePrice(ch.code, nextVisited);
        const subtotal = chPrice * ch.factor * ch.yieldVal;
        sum += subtotal;
        baseForPercent += subtotal;
      }
    }

    const finalPrice = sum > 0 ? sum : basePrice;
    computedPriceCache.set(code, finalPrice);
    return finalPrice;
  }

  if (rootCode) {
    getEffectivePrice(rootCode);
  }

  function getMeasurement(parentCode, childCode) {
    if (parentCode && measurements.has(`${parentCode}\\${childCode}`)) {
      return measurements.get(`${parentCode}\\${childCode}`);
    }
    if (measurements.has(childCode)) {
      return measurements.get(childCode);
    }
    return null;
  }

  return {
    meta,
    rootCode,
    concepts,
    decompositions,
    texts,
    measurements,
    getEffectivePrice,
    getMeasurement
  };
}
