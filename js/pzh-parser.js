/**
 * Parser experimental para archivos propietarios Presto 8.8 (.pzh / .pzha)
 * Devuelve la misma estructura de datos que parseBC3() para reutilizar toda la UI.
 */

const win1252 = new TextDecoder('windows-1252');

function readCString(bytes, offset, maxEnd) {
  let end = offset;
  while (end < maxEnd && bytes[end] !== 0) end++;
  return {
    text: win1252.decode(bytes.subarray(offset, end)),
    next: end + 1
  };
}

function isValidCode13(bytes, offset) {
  if (offset + 13 > bytes.length) return false;
  let hasNonSpace = false;
  for (let i = 0; i < 13; i++) {
    const b = bytes[offset + i];
    if (b < 0x20 || b > 0x7E) return false;
    if (b !== 0x20) hasNonSpace = true;
  }
  return hasNonSpace;
}

function readCode13(bytes, offset) {
  return win1252.decode(bytes.subarray(offset, offset + 13)).trim();
}

export function parsePZH(arrayBuffer, fileName = 'presupuesto.pzh') {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);

  const readU32 = (off) => (off + 4 <= bytes.length ? view.getUint32(off, true) : 0);
  const readF64 = (off) => (off + 8 <= bytes.length ? view.getFloat64(off, true) : 0);

  // Leer slots de la cabecera (base 0x001e, 88 bytes cada slot)
  const getSlot = (idx) => {
    const base = 0x001e + idx * 88;
    return {
      count: readU32(base + 4),
      start: readU32(base + 8),
      end: readU32(base + 12)
    };
  };

  const slotConcepts = getSlot(0);
  const slotRelations = getSlot(1);
  const slotTexts = getSlot(2);
  const slotMeas = getSlot(4);

  // Extraer título de obra de la cabecera (registro alrededor de 0x09c2)
  let projectTitle = fileName.replace(/\.(pzh|pzha)$/i, '');
  let prestoVersion = 'Presto 8.x';
  if (bytes.length > 0x09e0) {
    const hdrEnd = Math.min(bytes.length, 0x0b50);
    // Buscar tag 0x01 ("8.0") y tag 0x03 (nombre de obra)
    const verOff = 0x09c6;
    if (bytes[verOff] === 0x01) {
      const v = readCString(bytes, verOff + 1, hdrEnd);
      if (v.text) prestoVersion = `Presto ${v.text}`;
      // Buscar tag 0x03 cerca
      for (let i = v.next; i < Math.min(hdrEnd, v.next + 10); i++) {
        if (bytes[i] === 0x03) {
          const t = readCString(bytes, i + 1, hdrEnd);
          if (t.text.trim()) projectTitle = t.text.trim();
          break;
        }
      }
    }
  }

  const meta = {
    fileName,
    software: `${prestoVersion} (.pzh experimental)`,
    version: prestoVersion,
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

  const concepts = new Map();
  const decompositions = new Map();
  const texts = new Map();
  const measurements = new Map();

  // 1. Parsear Conceptos (Slot 0)
  const conceptStarts = [];
  if (slotConcepts.start > 0 && slotConcepts.end > slotConcepts.start) {
    let expectedId = 0;
    const limit = Math.min(bytes.length - 20, slotConcepts.end);
    for (let off = slotConcepts.start; off < limit; off++) {
      if (readU32(off) === expectedId && isValidCode13(bytes, off + 4)) {
        conceptStarts.push({ id: expectedId, off, code: readCode13(bytes, off + 4) });
        expectedId++;
        off += 16;
        if (slotConcepts.count > 0 && expectedId >= slotConcepts.count) break;
      }
    }
  }

  const conceptById = new Map();
  const conceptsWithText = [];
  for (let i = 0; i < conceptStarts.length; i++) {
    const { id, off, code } = conceptStarts[i];
    const end = i + 1 < conceptStarts.length
      ? conceptStarts[i + 1].off - 4
      : Math.min(bytes.length, slotConcepts.end);

    const hasText = bytes[off + 17] === 0x01 && (bytes[off + 18] & 0x01) === 1;
    if (hasText) {
      conceptsWithText.push(code);
    }

    let unit = '';
    let summary = '';
    let price = 0;
    let impPres = 0;
    let canPres = 0;

    // Recorrer tags TLV del registro desde off + 17
    let k = off + 17;
    while (k < end) {
      const tag = bytes[k++];
      if (tag === 0x01) {
        k += 2; // 2 bytes flags
      } else if (tag === 0x02 || tag === 0x03 || tag === 0x0d || tag === 0x0e || tag === 0x0f || tag === 0x10 || tag === 0x3a || tag === 0x43) {
        k += 1;
      } else if (tag === 0x04) {
        const s = readCString(bytes, k, end);
        k = s.next;
      } else if (tag === 0x05) {
        const u = readCString(bytes, k, end);
        unit = u.text.trim();
        k = u.next;
      } else if (tag === 0x06) {
        const r = readCString(bytes, k, end);
        summary = r.text.trim();
        k = r.next;
      } else if (tag === 0x08) {
        k += 2; // fecha uint16
      } else if (tag === 0x09 && k + 8 <= end) {
        const v = readF64(k);
        if (Number.isFinite(v)) price = v;
        k += 8;
      } else if (tag === 0x34 && k + 8 <= end) {
        const v = readF64(k);
        if (Number.isFinite(v)) impPres = v;
        k += 8;
      } else if (tag === 0x42 && k + 8 <= end) {
        const v = readF64(k);
        if (Number.isFinite(v)) canPres = v;
        k += 8;
      } else if (
        (tag === 0x0a || tag === 0x0b || tag === 0x0c ||
         tag === 0x35 || tag === 0x36 || tag === 0x37 ||
         tag === 0x38 || tag === 0x39 || tag === 0x44 || tag === 0x45) &&
        k + 8 <= end
      ) {
        k += 8; // otros doubles (PrObj, PrReal, PrCert, etc.)
      } else {
        // Fallback: si tras 0x06 todavía no leímos 0x09, buscarlo directamente
        break;
      }
    }

    // Fallback seguro por si algún tag intermedio desconocido detuvo el bucle antes de 0x08..0x09
    if (price === 0 && impPres === 0) {
      for (let m = off + 20; m <= end - 11; m++) {
        // Patrón muy característico en Presto 8.8: 0x00 (fin resumen) 0x08 <2B fecha> 0x09 <8B double PrPres>
        if (bytes[m] === 0x00 && bytes[m + 1] === 0x08 && bytes[m + 4] === 0x09) {
          const v = readF64(m + 5);
          if (Number.isFinite(v) && Math.abs(v) < 1e10) {
            price = v;
            break;
          }
        }
      }
    }

    const finalConceptPrice = price !== 0 ? price : impPres;

    const conceptObj = {
      code,
      unit,
      summary: summary || code,
      price: finalConceptPrice,
      canPres,
      date: '',
      type: '0',
      isRoot: false,
      isChapter: !unit
    };
    concepts.set(code, conceptObj);
    conceptById.set(id, code);
  }

  // 2. Parsear Relaciones Padre -> Hijo (Slot 1)
  const relStarts = [];
  if (slotRelations.start > 0 && slotRelations.end > slotRelations.start) {
    let expectedId = 0;
    const limit = Math.min(bytes.length - 38, slotRelations.end);
    for (let off = slotRelations.start; off < limit; off++) {
      if (
        readU32(off) === expectedId &&
        isValidCode13(bytes, off + 12) &&
        isValidCode13(bytes, off + 25)
      ) {
        relStarts.push({ id: expectedId, off });
        expectedId++;
        off += 37;
        if (slotRelations.count > 0 && expectedId >= slotRelations.count) break;
      }
    }
  }

  const parentSet = new Set();
  const childSet = new Set();
  for (let i = 0; i < relStarts.length; i++) {
    const off = relStarts[i].off;
    const end = i + 1 < relStarts.length
      ? relStarts[i + 1].off - 4
      : Math.min(bytes.length, slotRelations.end);

    const parent = readCode13(bytes, off + 12);
    const child = readCode13(bytes, off + 25);
    let yieldVal = 1;

    // Buscar tag 0x0e (cantidad/rendimiento) o 0x0d seguido de double
    for (let k = off + 38; k <= end - 9; k++) {
      if (bytes[k] === 0x0e || bytes[k] === 0x0d) {
        const val = readF64(k + 1);
        if (Number.isFinite(val) && Math.abs(val) < 1e9) {
          yieldVal = val;
          if (bytes[k] === 0x0e) break;
        }
      }
    }

    if (!decompositions.has(parent)) decompositions.set(parent, []);
    decompositions.get(parent).push({ code: child, factor: 1, yieldVal });
    parentSet.add(parent);
    childSet.add(child);
  }

  // Marcar como capítulo todo concepto que tenga hijos y no tenga unidad
  for (const pCode of parentSet) {
    const c = concepts.get(pCode);
    if (c && !c.unit) c.isChapter = true;
  }

  // Si hay un único nodo padre raíz (ej. "BRUSELAS"), usarlo directamente como rootCode
  let rootCode = 'OBRA##';
  const topChapters = [];
  for (const pCode of parentSet) {
    if (!childSet.has(pCode)) {
      topChapters.push({ code: pCode, factor: 1, yieldVal: 1 });
    }
  }
  if (topChapters.length === 1 && concepts.has(topChapters[0].code)) {
    rootCode = topChapters[0].code;
    concepts.get(rootCode).isRoot = true;
    concepts.get(rootCode).isChapter = false;
  } else {
    concepts.set(rootCode, {
      code: rootCode,
      unit: '',
      summary: projectTitle,
      price: 0,
      date: '',
      type: '0',
      isRoot: true,
      isChapter: false
    });
    decompositions.set(rootCode, topChapters);
  }

  // 3. Extraer Textos largos no comprimidos (Slot 2)
  // Nota: en Slot 2 `len` incluye los 4 bytes de cabecera, por lo que el salto es `off += len`.
  if (slotTexts.start > 0 && slotTexts.end > slotTexts.start) {
    let off = slotTexts.start;
    const limit = Math.min(bytes.length - 17, slotTexts.end);
    for (let i = 0; i < (slotTexts.count || 1000) && off < limit; i++) {
      const len = readU32(off);
      const id = readU32(off + 4);
      const uncomp = readU32(off + 9);
      const stored = readU32(off + 13);
      if (len < 17 || off + len > bytes.length) break;
      if (uncomp > 0 && uncomp === stored && off + 17 + stored <= bytes.length) {
        const txt = win1252.decode(bytes.subarray(off + 17, off + 17 + stored)).trim();
        const code = conceptsWithText[id] || conceptById.get(id);
        if (code && txt) texts.set(code, txt);
      }
      off += len;
    }
  }

  // 4. Parsear Líneas de Medición (Slot 4) validando que parent y child existan en concepts
  const measStarts = [];
  if (slotMeas.start > 0 && slotMeas.end > slotMeas.start) {
    const limit = Math.min(bytes.length - 36, slotMeas.end);
    for (let off = slotMeas.start; off < limit; off++) {
      if (isValidCode13(bytes, off + 9) && isValidCode13(bytes, off + 22)) {
        const pCode = readCode13(bytes, off + 9);
        const cCode = readCode13(bytes, off + 22);
        if (concepts.has(pCode) && concepts.has(cCode)) {
          const recId = readU32(off);
          const lineOrd = readU32(off + 4);
          if (recId < 100000 && lineOrd < 10000) {
            measStarts.push({ id: recId, off });
            off += 34;
          }
        }
      }
    }
  }

  for (let i = 0; i < measStarts.length; i++) {
    const off = measStarts[i].off;
    const end = i + 1 < measStarts.length
      ? measStarts[i + 1].off - 4
      : Math.min(bytes.length, slotMeas.end);

    const parent = readCode13(bytes, off + 9);
    const child = readCode13(bytes, off + 22);

    let comment = '';
    let udsVal = null;
    let lenVal = null;
    let widVal = null;
    let heiVal = null;

    let k = off + 35;
    // Saltar posible byte de versión/flag (0x01)
    if (k < end && bytes[k] === 0x01) k++;

    while (k < end) {
      const tag = bytes[k];
      if (tag === 0x04) {
        const s = readCString(bytes, k + 1, end);
        comment = s.text.trim();
        k = s.next;
      } else if (tag === 0x0c && k + 9 <= end) {
        udsVal = readF64(k + 1);
        k += 9;
      } else if (tag === 0x0d && k + 9 <= end) {
        lenVal = readF64(k + 1);
        k += 9;
      } else if (tag === 0x0e && k + 9 <= end) {
        widVal = readF64(k + 1);
        k += 9;
      } else if (tag === 0x0f && k + 9 <= end) {
        heiVal = readF64(k + 1);
        k += 9;
      } else {
        k++;
      }
    }

    const hasDims = udsVal !== null || lenVal !== null || widVal !== null || heiVal !== null;
    let partial = null;
    if (hasDims) {
      partial =
        (udsVal !== null ? udsVal : 1) *
        (lenVal !== null ? lenVal : 1) *
        (widVal !== null ? widVal : 1) *
        (heiVal !== null ? heiVal : 1);
    }

    const key = `${parent}\\${child}`;
    if (!measurements.has(key)) {
      measurements.set(key, { parent, child, total: 0, lines: [] });
    }
    const m = measurements.get(key);
    m.lines.push({
      type: '',
      comment,
      uds: udsVal !== null ? String(udsVal) : '',
      length: lenVal !== null ? String(lenVal) : '',
      width: widVal !== null ? String(widVal) : '',
      height: heiVal !== null ? String(heiVal) : '',
      partial
    });
    if (partial !== null) m.total += partial;
  }

  // Cálculo de precios efectivos (respetando PrPres almacenado por Presto cuando > 0)
  const priceCache = new Map();
  function getEffectivePrice(code, visited = new Set()) {
    if (priceCache.has(code)) return priceCache.get(code);
    if (visited.has(code)) return 0;

    const concept = concepts.get(code);
    const basePrice = concept ? concept.price : 0;
    if (basePrice > 0) {
      priceCache.set(code, basePrice);
      return basePrice;
    }

    const children = decompositions.get(code);
    if (!children || children.length === 0) {
      priceCache.set(code, basePrice);
      return basePrice;
    }

    const nextVisited = new Set(visited);
    nextVisited.add(code);
    let sum = 0;
    for (const ch of children) {
      const m = getMeasurement(code, ch.code);
      const qty = m && m.total ? m.total : ch.yieldVal * ch.factor;
      sum += getEffectivePrice(ch.code, nextVisited) * qty;
    }
    const finalPrice = sum > 0 ? sum : basePrice;
    priceCache.set(code, finalPrice);
    return finalPrice;
  }

  function getMeasurement(parentCode, childCode) {
    if (parentCode && measurements.has(`${parentCode}\\${childCode}`)) {
      return measurements.get(`${parentCode}\\${childCode}`);
    }
    for (const [, val] of measurements) {
      if (val.child === childCode) return val;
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
