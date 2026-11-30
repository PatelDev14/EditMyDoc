/* The OCR engine and English model are loaded from this app only when needed. */
const ocrAssets = new URL('vendor/ocr/', document.baseURI);
let ocrLibrary;

function loadOcrLibrary() {
  ocrLibrary ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = new URL('tesseract.min.js', ocrAssets);
    script.onload = () => resolve(window.Tesseract);
    script.onerror = () => {
      script.remove();
      reject(new Error('Could not load the OCR engine.'));
    };
    document.head.append(script);
  }).catch(error => {
    ocrLibrary = undefined;
    throw error;
  });
  return ocrLibrary;
}

async function openOcrWorker() {
  const tesseract = await loadOcrLibrary();
  // Tesseract 6 reports some initialization failures through errorHandler only.
  return new Promise((resolve, reject) => {
    tesseract.createWorker('eng', 1, {
      workerPath: new URL('worker.min.js', ocrAssets).href,
      corePath: new URL('tesseract-core-lstm.wasm.js', ocrAssets).href,
      langPath: ocrAssets.href.replace(/\/$/, ''),
      workerBlobURL: false,
      cacheMethod: 'none',
      errorHandler: error => reject(new Error(String(error)))
    }).then(resolve, reject);
  });
}

async function recognizeScannedPage(page, worker) {
  const size = page.getViewport({ scale: 1 });
  const scale = Math.min(3, 4096 / Math.max(size.width, size.height),
    Math.sqrt(8_000_000 / (size.width * size.height)));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  try {
    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    const { data } = await worker.recognize(canvas, {}, { blocks: true });
    return { blocks: data.blocks || [], width: viewport.width, height: viewport.height };
  } finally {
    canvas.width = canvas.height = 0;
  }
}

function findOcrRedactionBoxes({ blocks, width, height }, findRanges) {
  const boxes = [];
  for (const block of blocks) {
    for (const paragraph of block.paragraphs) {
      let text = '';
      const words = [];
      for (const line of paragraph.lines) {
        for (const word of line.words) {
          const value = word.text.trim();
          if (!value) continue;
          if (text) text += ' ';
          words.push({ start: text.length, end: text.length + value.length, bbox: word.bbox, line });
          text += value;
        }
      }

      const ranges = findRanges(text);
      let rangeIndex = 0;
      let group;
      for (const { start, end, bbox, line } of words) {
        while (ranges[rangeIndex]?.end <= start) rangeIndex++;
        if (!ranges[rangeIndex]) break;
        if (ranges[rangeIndex].start >= end) {
          group = undefined;
          continue;
        }
        const box = {
          x: Math.max(0, (bbox.x0 - 2) / width),
          y: Math.max(0, (bbox.y0 - 2) / height),
          right: Math.min(1, (bbox.x1 + 2) / width),
          bottom: Math.min(1, (bbox.y1 + 2) / height),
          suggestion: ranges[rangeIndex].suggestion
        };
        if (group?.line === line && group.rangeIndex === rangeIndex) {
          group.box.x = Math.min(group.box.x, box.x);
          group.box.y = Math.min(group.box.y, box.y);
          group.box.right = Math.max(group.box.right, box.right);
          group.box.bottom = Math.max(group.box.bottom, box.bottom);
        } else {
          boxes.push(box);
          group = { box, line, rangeIndex };
        }
      }
    }
  }
  return boxes;
}
