/* Draw annotation overlays in page-relative coordinates so zoom never changes their position. */
const pdfAnnotations = (() => {
  const controls = $('#annotationControls');
  const mode = $('#annotationMode');
  const color = $('#annotationColor');
  const note = $('#annotationNote');
  const noteField = $('#annotationNoteField');
  const undoButton = $('#annotationUndo');
  const message = $('#annotationStatus');
  const byPage = new Map();
  const history = [];
  let currentPage;
  let overlay;
  let gesture;

  function reset() {
    controls.hidden = true;
    byPage.clear();
    history.length = 0;
    currentPage = undefined;
    overlay = undefined;
    gesture = undefined;
    mode.value = 'browse';
    note.value = '';
    noteField.hidden = true;
    undoButton.disabled = true;
    message.textContent = '';
  }

  function start() {
    controls.hidden = false;
    message.textContent = 'Choose a mark, then draw on the page.';
  }

  function renderMark(ctx, width, height, mark) {
    const size = Math.min(width, height);
    const [first, last = first] = mark.points;
    const left = Math.min(first.x, last.x) * width;
    const top = Math.min(first.y, last.y) * height;
    const w = Math.abs(last.x - first.x) * width;
    const h = Math.abs(last.y - first.y) * height;
    ctx.save();
    ctx.fillStyle = ctx.strokeStyle = mark.color;
    ctx.lineWidth = size * .0045;
    ctx.lineJoin = ctx.lineCap = 'round';
    if (mark.kind === 'highlight') {
      ctx.globalAlpha = .32;
      ctx.fillRect(left, top, w, h);
    } else if (mark.kind === 'rectangle') {
      ctx.strokeRect(left, top, w, h);
    } else if (mark.kind === 'ellipse' && w && h) {
      ctx.beginPath();
      ctx.ellipse(left + w / 2, top + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (mark.kind === 'ink') {
      ctx.beginPath();
      ctx.moveTo(first.x * width, first.y * height);
      for (const point of mark.points.slice(1)) ctx.lineTo(point.x * width, point.y * height);
      ctx.stroke();
    } else if (mark.kind === 'note') {
      drawNote(ctx, width, height, mark, first, size);
    }
    ctx.restore();
  }

  function drawNote(ctx, width, height, mark, at, size) {
    const fontSize = size * .024;
    const lineHeight = fontSize * 1.35;
    const padding = fontSize * .6;
    const boxWidth = Math.min(width * .48, fontSize * 25);
    ctx.font = `${fontSize}px sans-serif`;
    ctx.textBaseline = 'top';
    const lines = mark.text.split('\n').flatMap(paragraph => {
      const wrapped = [''];
      for (const word of paragraph.trim().split(/\s+/)) {
        const tail = wrapped.at(-1);
        const line = tail ? tail + ' ' + word : word;
        if (tail && ctx.measureText(line).width > boxWidth - padding * 2) wrapped.push(word);
        else wrapped[wrapped.length - 1] = line;
      }
      return wrapped;
    });
    const boxHeight = lines.length * lineHeight + padding * 2;
    const x = Math.max(0, Math.min(at.x * width, width - boxWidth));
    const y = Math.max(0, Math.min(at.y * height, height - boxHeight));
    ctx.fillStyle = '#fffbeb';
    ctx.fillRect(x, y, boxWidth, boxHeight);
    ctx.strokeRect(x, y, boxWidth, boxHeight);
    ctx.fillStyle = '#111827';
    lines.forEach((line, index) => {
      ctx.fillText(line, x + padding, y + padding + index * lineHeight, boxWidth - padding * 2);
    });
  }

  function paint(canvas, marks) {
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const mark of marks) renderMark(ctx, canvas.width, canvas.height, mark);
  }

  function redraw() {
    if (!overlay) return;
    const marks = byPage.get(currentPage) || [];
    paint(overlay, gesture ? [...marks, gesture.mark] : marks);
  }

  function update(messageText) {
    undoButton.disabled = !history.length;
    message.textContent = messageText;
    clearOut();
    renderList();
    redraw();
  }

  function add(mark) {
    if (!byPage.has(currentPage)) byPage.set(currentPage, []);
    byPage.get(currentPage).push(mark);
    history.push(currentPage);
    update('Mark added to page ' + currentPage + '.');
  }

  function undo() {
    if (running || !history.length) return;
    const number = history.pop();
    const marks = byPage.get(number);
    marks.pop();
    if (!marks.length) byPage.delete(number);
    update('Undid the last mark on page ' + number + '.');
  }

  function point(event) {
    const rect = overlay.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height))
    };
  }

  function positionGesture(event) {
    if (event.pointerId !== gesture?.id) return;
    const at = point(event);
    if (gesture.mark.kind === 'ink') gesture.mark.points.push(at);
    else gesture.mark.points[1] = at;
    redraw();
  }

  function showPage(canvas, number) {
    currentPage = number;
    gesture = undefined;
    const surface = document.createElement('div');
    surface.className = 'annotation-surface';
    surface.style.width = canvas.style.width;
    overlay = document.createElement('canvas');
    overlay.className = 'annotation-overlay';
    overlay.width = canvas.width;
    overlay.height = canvas.height;
    overlay.tabIndex = -1;
    overlay.setAttribute('aria-label', 'Draw annotations on page ' + number);
    overlay.dataset.active = String(mode.value !== 'browse');
    surface.append(canvas, overlay);
    redraw();

    overlay.addEventListener('pointerdown', event => {
      if (running || gesture || event.button !== 0 || mode.value === 'browse' ||
          $('#viewerViewport').hasAttribute('aria-busy')) return;
      event.preventDefault();
      overlay.focus({ preventScroll: true });
      const mark = { kind: mode.value, color: color.value, points: [point(event)] };
      if (mark.kind === 'note') {
        mark.text = note.value.trim();
        if (!mark.text) {
          message.textContent = 'Enter note text, then click a place on the page.';
          note.focus();
          return;
        }
        add(mark);
        note.value = '';
        return;
      }
      gesture = { id: event.pointerId, mark };
      overlay.setPointerCapture(event.pointerId);
    });
    overlay.addEventListener('pointermove', positionGesture);
    overlay.addEventListener('pointerup', event => {
      if (event.pointerId !== gesture?.id) return;
      positionGesture(event);
      const { mark } = gesture;
      gesture = undefined;
      const first = mark.points[0];
      const moved = mark.points.some(at => Math.hypot(at.x - first.x, at.y - first.y) > .003);
      if (moved) add(mark);
      else redraw();
    });
    function cancelGesture(event) {
      if (event.currentTarget !== overlay || event.pointerId !== gesture?.id) return;
      gesture = undefined;
      redraw();
    }
    overlay.addEventListener('pointercancel', cancelGesture);
    overlay.addEventListener('lostpointercapture', cancelGesture);
    return surface;
  }

  async function exportPdf(file, getPage) {
    if (!history.length) throw new Error('Add at least one annotation before exporting.');
    const documentPdf = await loadPdf(file);
    for (const [number, marks] of byPage) {
      const sourcePage = await getPage(number);
      const viewport = sourcePage.getViewport({ scale: 1 });
      const scale = Math.min(3, 4096 / Math.max(viewport.width, viewport.height),
        Math.sqrt(8_000_000 / (viewport.width * viewport.height)));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.ceil(viewport.width * scale));
      canvas.height = Math.max(1, Math.ceil(viewport.height * scale));
      paint(canvas, marks);
      const image = await documentPdf.embedPng(await (await toBlob(canvas, 'image/png')).arrayBuffer());
      const [x, y] = viewport.convertToPdfPoint(0, viewport.height);
      const [rightX, rightY] = viewport.convertToPdfPoint(viewport.width, viewport.height);
      const [topX, topY] = viewport.convertToPdfPoint(0, 0);
      documentPdf.getPage(number - 1).drawImage(image, {
        x, y,
        width: Math.hypot(rightX - x, rightY - y),
        height: Math.hypot(topX - x, topY - y),
        rotate: degrees(Math.atan2(rightY - y, rightX - x) * 180 / Math.PI)
      });
      canvas.width = canvas.height = 0;
    }
    return [{
      name: base(file) + '-annotated.pdf',
      blob: pdfBlob(await savePdf(documentPdf)),
      note: history.length + ' annotation(s)'
    }];
  }

  mode.addEventListener('change', () => {
    noteField.hidden = mode.value !== 'note';
    if (overlay) overlay.dataset.active = String(mode.value !== 'browse');
    message.textContent = mode.value === 'note' ? 'Enter note text, then click the page.'
      : mode.value === 'browse' ? 'Choose a mark to annotate the page.' : 'Drag on the page to draw.';
  });
  undoButton.addEventListener('click', undo);

  return { reset, start, showPage, hasMarks: () => history.length > 0, undo, exportPdf };
})();
