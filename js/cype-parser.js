/**
 * Parser nativo para presupuestos de CYPE Arquímedes (.dbz)
 * Un archivo .dbz es un contenedor ZIP estándar con el índice (.i00) y los datos (.d00).
 * Descomprime en el navegador con DecompressionStream('deflate-raw') sin librerías externas.
 */

const cypeWin1252 = new TextDecoder('windows-1252');

async function inflateRawBytes(compressed) {
  if (typeof DecompressionStream !== 'undefined') {
    const ds = new DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    writer.write(compressed);
    writer.close();
    const out = await new Response(ds.readable).arrayBuffer();
    return new Uint8Array(out);
  }
  throw new Error('Este navegador no soporta DecompressionStream (actualiza Chrome/Safari).');
}

async function unzipDBZ(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);

  // Buscar End of Central Directory (PK\x05\x06)
  let eocd = -1;
  const minPos = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minPos; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) {
    throw new Error('El archivo .dbz no es un contenedor ZIP válido.');
  }

  const cdCount = view.getUint16(eocd + 10, true);
  const cdOffset = view.getUint32(eocd + 16, true);

  let idxBytes = null;
  let datBytes = null;
  let pos = cdOffset;

  for (let i = 0; i < cdCount && pos + 46 <= bytes.length; i++) {
    if (view.getUint32(pos, true) !== 0x02014b50) break;
    const method = view.getUint16(pos + 10, true);
    const compSize = view.getUint32(pos + 20, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localHeaderOff = view.getUint32(pos + 42, true);
    const name = cypeWin1252.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + commentLen;

    const lower = name.toLowerCase();
    if (!lower.endsWith('.i00') && !lower.endsWith('.d00')) continue;

    // Leer Local File Header para encontrar el inicio exacto del flujo comprimido
    const lhNameLen = view.getUint16(localHeaderOff + 26, true);
    const lhExtraLen = view.getUint16(localHeaderOff + 28, true);
    const dataStart = localHeaderOff + 30 + lhNameLen + lhExtraLen;
    const rawSlice = bytes.subarray(dataStart, dataStart + compSize);

    let extracted;
    if (method === 0) {
      extracted = rawSlice;
    } else if (method === 8) {
      extracted = await inflateRawBytes(rawSlice);
    } else {
      throw new Error(`Método de compresión ZIP no soportado (${method}).`);
    }

    if (lower.endsWith('.i00')) idxBytes = extracted;
    else if (lower.endsWith('.d00')) datBytes = extracted;
  }

  if (!idxBytes || !datBytes) {
    throw new Error('No se encontraron los datos internos (.i00 / .d00) dentro del archivo .dbz.');
  }
  return { idxBytes, datBytes };
}

function parseCypeTable(tb, fallbackTotal = 0) {
  const view = new DataView(tb.buffer, tb.byteOffset, tb.byteLength);
  const readU16 = (o) => view.getUint16(o, true);
  const readU32 = (o) => view.getUint32(o, true);
  const readF64 = (o) => view.getFloat64(o, true);

  if (tb.length < 14) return { total: fallbackTotal, lines: [] };

  // Offset 6 indica si existen bloques de cabecera adicionales de 10 bytes antes de rowCount
  const extraHdrBlocks = readU16(6);
  const rowCountOff = 10 + extraHdrBlocks * 10;
  if (rowCountOff + 4 > tb.length) return { total: fallbackTotal, lines: [] };

  const rowCount = readU32(rowCountOff);
  let p = rowCountOff + 4;
  const lines = [];
  let sum = 0;

  for (let r = 0; r < rowCount && p < tb.length; r++) {
    const rowType = tb[p++];
    if (rowType === 0) {
      if (p + 3 > tb.length) break;
      const numD = tb[p++];
      const mask = tb[p++];
      const flags = tb[p++];
      if (p + numD * 12 + 2 > tb.length) break;

      const vals = [];
      for (let d = 0; d < numD; d++) {
        vals.push(readF64(p));
        p += 8;
      }
      p += numD * 4; // 0xffffffff por cada dimensión

      const cLen = readU16(p);
      p += 2;
      const comment = p + cLen <= tb.length
        ? cypeWin1252.decode(tb.subarray(p, p + cLen)).trim()
        : '';
      p += cLen;
      if (p + 4 <= tb.length) p += 4; // 00000000

      // Asignar valores a Uds (0x01), Largo (0x02), Ancho (0x04), Alto (0x08)
      let uds = '', length = '', width = '', height = '';
      let vi = 0;
      const dimBits = [0x01, 0x02, 0x04, 0x08];
      const assigned = ['', '', '', ''];
      for (let b = 0; b < 4; b++) {
        if ((mask & dimBits[b]) && vi < vals.length) {
          assigned[b] = String(Number(vals[vi].toFixed(4)));
          vi++;
        }
      }
      // Si sobrase algún valor no mapeado por los 4 bits, asignarlo en hueco libre
      while (vi < vals.length) {
        const emptySlot = assigned.indexOf('');
        if (emptySlot === -1) break;
        assigned[emptySlot] = String(Number(vals[vi].toFixed(4)));
        vi++;
      }
      [uds, length, width, height] = assigned;

      let partial = null;
      if (vals.length > 0) {
        partial = vals.reduce((a, b) => a * b, 1);
        sum += partial;
      }

      if (comment || vals.length > 0) {
        lines.push({
          type: '',
          comment,
          uds,
          length,
          width,
          height,
          partial
        });
      }
    } else if (rowType === 1 || rowType === 2) {
      // Fila de inicio de bloque (1) o subtotal (2)
      let subComment = '';
      if (p + 5 <= tb.length) {
        const cLen = readU16(p + 3);
        if (cLen > 0 && p + 5 + cLen + 4 <= tb.length && tb[p + 5 + cLen + 4] === 0xff) {
          subComment = cypeWin1252.decode(tb.subarray(p + 5, p + 5 + cLen)).trim();
          p += 5 + cLen + 4;
        } else {
          p += 9;
        }
      } else {
        p += 9;
      }
      if (rowType === 2 && subComment) {
        lines.push({
          type: '1',
          comment: subComment,
          uds: '', length: '', width: '', height: '',
          partial: null
        });
      }
    } else {
      break;
    }

    // Saltar separador 0xff 0x00 entre filas
    if (p + 2 <= tb.length && tb[p] === 0xff && tb[p + 1] === 0x00) {
      p += 2;
    }
  }

  return {
    total: fallbackTotal || sum,
    lines
  };
}

export function parseCypeIdxDat(idxBytes, datBytes, fileName = 'presupuesto.dbz') {
  const idxView = new DataView(idxBytes.buffer, idxBytes.byteOffset, idxBytes.byteLength);
  const datView = new DataView(datBytes.buffer, datBytes.byteOffset, datBytes.byteLength);

  const count = idxView.getUint32(10, true);
  let pos = 14;
  const entries = new Map();

  for (let i = 0; i < count && pos + 14 <= idxBytes.length; i++) {
    const keyLen = idxView.getUint16(pos, true);
    if (pos + 14 + keyLen > idxBytes.length) break;
    const key = cypeWin1252.decode(idxBytes.subarray(pos + 2, pos + 2 + keyLen));
    const off = idxView.getUint32(pos + 2 + keyLen, true);
    const len = idxView.getUint32(pos + 6 + keyLen, true);
    const extraLen = idxView.getUint32(pos + 10 + keyLen, true);
    let extraOff = 0;
    pos += 14 + keyLen;
    if (extraLen > 0 && pos + 4 <= idxBytes.length) {
      extraOff = idxView.getUint32(pos, true);
      pos += 4;
    }
    entries.set(key, { key, off, len, extraLen, extraOff });
  }

  const meta = {
    fileName,
    software: 'CYPE Arquímedes (.dbz)',
    version: 'Arquímedes',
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

  const ROOT_CODE = 'OBRA##';
  const mapCode = (raw) => (raw === '\x01' ? ROOT_CODE : raw);

  // Recorrer todos los conceptos IC<codigo>
  for (const [key, e] of entries) {
    if (!key.startsWith('IC')) continue;
    if (e.off + e.len > datBytes.length || e.len < 20) continue;

    const rawCode = key.slice(2);
    const code = mapCode(rawCode);
    const b = datBytes.subarray(e.off, e.off + e.len);
    const bv = new DataView(b.buffer, b.byteOffset, b.byteLength);

    let p = 8;
    const uLen = bv.getUint16(p, true); p += 2;
    const unit = cypeWin1252.decode(b.subarray(p, p + uLen)).trim(); p += uLen;
    if (p + 7 > b.length) continue;
    const nature = b[p + 1];
    p += 7;

    if (p + 2 > b.length) continue;
    const sLen = bv.getUint16(p, true); p += 2;
    const summary = cypeWin1252.decode(b.subarray(p, p + sLen)).trim(); p += sLen;

    if (p + 2 > b.length) continue;
    const tLen = bv.getUint16(p, true); p += 2;
    const fullText = cypeWin1252.decode(b.subarray(p, p + tLen)).trim(); p += tLen;

    const price = p + 13 <= b.length ? bv.getFloat64(p + 5, true) : 0;

    // Tipo FIEBDC aproximado según naturaleza CYPE
    let cType = '0';
    if (nature === 16) cType = '1';      // Mano de obra
    else if (nature === 32) cType = '2'; // Maquinaria
    else if (nature === 48) cType = '3'; // Materiales

    const isRoot = rawCode === '\x01' || nature === 7;
    const isChapter = nature === 3;

    concepts.set(code, {
      code,
      unit,
      summary: summary || code,
      price: Number.isFinite(price) ? price : 0,
      date: '',
      type: cType,
      isRoot,
      isChapter
    });

    if (fullText && fullText !== summary) {
      texts.set(code, fullText);
    }

    // Parsear descomposición de capítulos / obra raíz
    if (isRoot || isChapter) {
      let cp = p + 42;
      if (cp + 6 <= b.length) {
        const refLen = bv.getUint16(cp, true); cp += 2 + refLen;
        if (cp + 4 > b.length) continue;
        const nTags = bv.getUint32(cp, true); cp += 4;
        for (let t = 0; t < nTags && cp + 2 <= b.length; t++) {
          cp += 1;
          if (b[cp++] === 1 && cp + 2 <= b.length) {
            const tl = bv.getUint16(cp, true); cp += 2 + tl;
          }
        }
        if (cp + 4 > b.length) continue;
        const nCh = bv.getUint32(cp, true); cp += 4;
        const list = [];

        for (let i = 0; i < nCh && cp + 3 <= b.length; i++) {
          if (b[cp++] !== 0x01) break;
          const cLen = bv.getUint16(cp, true); cp += 2;
          if (cp + cLen + 22 > b.length) break;
          const chCode = mapCode(cypeWin1252.decode(b.subarray(cp, cp + cLen)));
          cp += cLen;
          const typeByte = b[cp + 2];
          cp += 6; // 2B orden + 1B typeByte + 3B ceros
          const factor = bv.getFloat64(cp, true); cp += 8;
          const yieldVal = bv.getFloat64(cp, true); cp += 8;

          let medicKey = null;
          if ((typeByte & 0x08) !== 0) {
            // Subcapítulo
            cp += 34;
          } else {
            // Partida con posible referencia MEDIC_xxxxxxxx
            cp += 31;
            if (cp < b.length && b[cp] === 0x01) {
              cp++;
              if (cp + 2 <= b.length) {
                const mLen = bv.getUint16(cp, true); cp += 2;
                if (cp + mLen <= b.length) {
                  medicKey = cypeWin1252.decode(b.subarray(cp, cp + mLen));
                  cp += mLen;
                }
              }
              cp += 4;
            } else {
              cp += 4;
            }
          }

          list.push({
            code: chCode,
            factor: Number.isFinite(factor) && factor !== 0 ? factor : 1,
            yieldVal: Number.isFinite(yieldVal) ? yieldVal : 1
          });

          // Extraer medición detallada de MEDIC_ -> TBLME_ si existe
          if (medicKey && entries.has(medicKey)) {
            const me = entries.get(medicKey);
            const mb = datBytes.subarray(me.off, me.off + me.len);
            const mTotal = mb.length >= 18
              ? new DataView(mb.buffer, mb.byteOffset, mb.byteLength).getFloat64(10, true)
              : yieldVal;
            const tblMatch = cypeWin1252.decode(mb).match(/TBLME_\d+/);
            if (tblMatch && entries.has(tblMatch[0])) {
              const te = entries.get(tblMatch[0]);
              const tb = datBytes.subarray(te.off, te.off + te.len);
              const parsedTbl = parseCypeTable(tb, mTotal);
              measurements.set(`${code}\\${chCode}`, {
                parent: code,
                child: chCode,
                total: parsedTbl.total,
                lines: parsedTbl.lines
              });
            }
          }
        }
        decompositions.set(code, list);
      }
    } else if (nature === 2) {
      // Partida: descomposición en simples (mano de obra, maquinaria, materiales, %)
      let cp = p + 34;
      if (cp + 6 <= b.length) {
        const refLen = bv.getUint16(cp, true); cp += 2 + refLen;
        if (cp + 4 > b.length) continue;
        const nTags = bv.getUint32(cp, true); cp += 4;
        for (let t = 0; t < nTags && cp + 2 <= b.length; t++) {
          cp += 1;
          if (b[cp++] === 1 && cp + 2 <= b.length) {
            const tl = bv.getUint16(cp, true); cp += 2 + tl;
          }
        }
        if (cp + 4 > b.length) continue;
        const nCh = bv.getUint32(cp, true); cp += 4;
        const list = [];

        for (let i = 0; i < nCh && cp + 3 <= b.length; i++) {
          if (b[cp++] !== 0x01) break;
          const cLen = bv.getUint16(cp, true); cp += 2;
          if (cp + cLen + 12 > b.length) break;
          const chCode = cypeWin1252.decode(b.subarray(cp, cp + cLen));
          cp += cLen;
          cp += 4; // flags
          const yieldVal = bv.getFloat64(cp, true); cp += 8;
          cp += 31;
          list.push({
            code: chCode,
            factor: 1,
            yieldVal: chCode.startsWith('%') ? yieldVal * 100 : yieldVal
          });
        }
        if (list.length > 0) {
          decompositions.set(code, list);
        }
      }
    }
  }

  // Fallback de textos largos desde TXC_<codigo> si algún concepto no lo tenía en IC
  for (const [key, e] of entries) {
    if (!key.startsWith('TXC_')) continue;
    const code = key.slice(4);
    if (texts.has(code) || !concepts.has(code)) continue;
    const b = datBytes.subarray(e.off, e.off + e.len);
    if (b.length < 5) continue;
    const bv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let p = 1;
    const len1 = bv.getUint16(p, true); p += 2 + len1;
    if (p + 2 <= b.length) {
      const len2 = bv.getUint16(p, true); p += 2;
      if (p + len2 <= b.length) {
        const txt = cypeWin1252.decode(b.subarray(p, p + len2)).trim();
        if (txt) texts.set(code, txt);
      }
    }
  }

  const rootCode = concepts.has(ROOT_CODE) ? ROOT_CODE : concepts.keys().next().value;

  const priceCache = new Map();
  function getEffectivePrice(code, visited = new Set()) {
    if (priceCache.has(code)) return priceCache.get(code);
    if (visited.has(code)) return 0;

    const concept = concepts.get(code);
    if (concept && concept.price > 0) {
      priceCache.set(code, concept.price);
      return concept.price;
    }

    const children = decompositions.get(code);
    if (!children || children.length === 0) {
      const base = concept ? concept.price : 0;
      priceCache.set(code, base);
      return base;
    }

    const nextVisited = new Set(visited);
    nextVisited.add(code);
    let sum = 0;
    let basePct = 0;
    for (const ch of children) {
      if (ch.code.startsWith('%')) {
        sum += basePct * (ch.yieldVal / 100) * ch.factor;
      } else {
        const sub = getEffectivePrice(ch.code, nextVisited) * ch.factor * ch.yieldVal;
        sum += sub;
        basePct += sub;
      }
    }
    priceCache.set(code, sum);
    return sum;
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

export async function parseDBZ(arrayBuffer, fileName = 'presupuesto.dbz') {
  const { idxBytes, datBytes } = await unzipDBZ(arrayBuffer);
  return parseCypeIdxDat(idxBytes, datBytes, fileName);
}
