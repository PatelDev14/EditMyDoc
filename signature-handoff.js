/* The PDF carries the field locations. Signatures and strokes stay in this tab until export. */
const signatureHandoff = (() => {
  const prefix = 'PrivatePDFSignature_';
  const controls = $('#handoffControls');
  const statusLine = $('#handoffStatus');
  const undo = $('#handoffUndo');
  const place = $('#handoffPlace');
  const next = $('#handoffNext');
  const dialog = $('#handoffSign');
  const style = $('#handoffStyle');
  const typed = $('#handoffTyped');
  const pad = $('#handoffPad');
  const confirm = $('#handoffConfirm');
  const mode = $('#handoffMode');
  const remember = $('#handoffRemember');
  const savedActions = $('#handoffSavedActions');
  let fields = [];
  let signatures = new Map();
  let savedSignature;
  let activeField;
  let overlay;
  let currentPage;
  let placement;
  let placing = false;
  let strokes = [];
  let strokePointer;
  let navigate;

  function reset() {
    if (dialog.open) dialog.close();
    fields = [];
    signatures = new Map();
    mode.value = 'prepare';
    activeField = overlay = placement = navigate = undefined;
    placing = false;
    strokes = [];
    strokePointer = undefined;
    typed.value = '';
    drawPad();
    controls.hidden = true;
    statusLine.textContent = '';
  }

  function actionLabel() {
    return isSigning() ? 'Export signed PDF' : 'Export handoff PDF';
  }

  const isSigning = () => mode.value === 'sign';

  function canExport() {
    return fields.length > 0 && (!isSigning() || signatures.size === fields.length);
  }

  function update() {
    place.setAttribute('aria-pressed', String(placing));
    if (overlay) overlay.dataset.place = String(placing);
    undo.disabled = !fields.some(field => !field.existing);
    next.hidden = !isSigning();
    next.disabled = signatures.size === fields.length;
    statusLine.textContent = placing ? 'Drag a box where the signature should appear.'
      : isSigning()
      ? fields.length
        ? `${signatures.size} of ${fields.length} signed. Select a field to sign or edit it.`
        : 'Choose Place field to add a signature to this PDF.'
      : fields.length
        ? `${fields.length} signature field(s). Place another field or export a copy to share.`
        : 'Choose Place field to add a signature field for the recipient.';
    renderList();
  }

  async function start(pdf, isCurrent, goToPage) {
    const found = [];
    const existing = new Map();
    for (let number = 1; number <= pdf.numPages; number++) {
      if (!isCurrent()) return;
      const page = await pdf.getPage(number);
      const viewport = page.getViewport({ scale: 1 });
      for (const field of await page.getAnnotations({ intent: 'display' })) {
        if (field.fieldType !== 'Tx' || !field.fieldName?.startsWith(prefix)) continue;
        const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(field.rect);
        const entry = {
          number, name: field.fieldName, viewport, existing: true,
          box: { x: Math.min(x1, x2) / viewport.width, y: Math.min(y1, y2) / viewport.height,
            right: Math.max(x1, x2) / viewport.width, bottom: Math.max(y1, y2) / viewport.height }
        };
        found.push(entry);
        const value = typeof field.fieldValue === 'string' ? field.fieldValue.trim() : '';
        if (value) existing.set(entry, { style: 'type', value });
      }
    }
    if (!isCurrent()) return;
    fields = found;
    signatures = existing;
    mode.value = fields.length ? 'sign' : 'prepare';
    placing = !isSigning();
    navigate = goToPage;
    controls.hidden = false;
    update();
  }

  function position(element, box) {
    element.style.left = box.x * 100 + '%';
    element.style.top = box.y * 100 + '%';
    element.style.width = (box.right - box.x) * 100 + '%';
    element.style.height = (box.bottom - box.y) * 100 + '%';
  }

  function paintFields() {
    if (!overlay) return;
    overlay.replaceChildren();
    fields.forEach((field, index) => {
      if (field.number !== currentPage) return;
      const element = document.createElement(isSigning() ? 'button' : 'span');
      const signed = signatures.get(field);
      element.className = 'handoff-field';
      const label = signed ? 'Signed · Edit' : 'Sign here';
      element.textContent = isSigning() ? label : 'Signature ' + (index + 1);
      if (isSigning()) {
        element.type = 'button';
        element.setAttribute('aria-label', label + ', field ' + (index + 1));
        element.addEventListener('click', () => signField(field));
        if (signed?.style === 'type') {
          element.classList.add('handoff-signed');
          element.textContent = signed.value;
        } else if (signed?.style === 'draw') {
          const image = document.createElement('canvas');
          image.className = 'handoff-signature-preview';
          image.width = pad.width;
          image.height = pad.height;
          image.setAttribute('aria-hidden', 'true');
          drawStrokes(image.getContext('2d'), image.width, image.height, signed.value);
          element.replaceChildren(image);
        }
      }
      position(element, field.box);
      overlay.append(element);
    });
  }

  function point(event, element) {
    const bounds = element.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)),
      y: Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height))
    };
  }

  function rectangle(start, end) {
    return { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y),
      right: Math.max(start.x, end.x), bottom: Math.max(start.y, end.y) };
  }

  function showPage(canvas, number, viewport) {
    currentPage = number;
    placement = undefined;
    const surface = document.createElement('div');
    surface.className = 'annotation-surface';
    surface.style.width = canvas.style.width;
    const layer = document.createElement('div');
    layer.className = 'handoff-overlay';
    layer.dataset.place = String(placing);
    overlay = layer;
    surface.append(canvas, layer);
    paintFields();

    layer.addEventListener('pointerdown', event => {
      if (running || !placing || placement || event.button !== 0 || event.target.closest('button.handoff-field') ||
          $('#viewerViewport').hasAttribute('aria-busy')) return;
      event.preventDefault();
      const start = point(event, layer);
      const preview = document.createElement('span');
      preview.className = 'handoff-field';
      preview.textContent = 'Signature';
      layer.append(preview);
      placement = { id: event.pointerId, start, preview };
      position(preview, rectangle(start, start));
      layer.setPointerCapture(event.pointerId);
    });
    layer.addEventListener('pointermove', event => {
      if (event.pointerId !== placement?.id) return;
      position(placement.preview, rectangle(placement.start, point(event, layer)));
    });
    layer.addEventListener('pointerup', event => {
      if (event.pointerId !== placement?.id) return;
      const box = rectangle(placement.start, point(event, layer));
      placement = undefined;
      if ((box.right - box.x) * viewport.width >= 36 && (box.bottom - box.y) * viewport.height >= 14) {
        fields.push({ number, viewport, box, name: prefix + crypto.randomUUID() });
        if (isSigning()) placing = false;
        clearOut();
        update();
      } else {
        statusLine.textContent = 'Drag a wider and taller signature field.';
      }
      paintFields();
    });
    layer.addEventListener('lostpointercapture', event => {
      if (layer !== overlay || event.pointerId !== placement?.id) return;
      placement = undefined;
      paintFields();
    });
    return surface;
  }

  function signField(field) {
    if (running) return;
    activeField = field;
    remember.checked = false;
    loadSignature(signatures.get(field));
    dialog.showModal();
    (style.value === 'type' ? typed : style).focus();
  }

  function loadSignature(signature) {
    style.value = signature?.style || 'type';
    typed.value = signature?.style === 'type' ? signature.value : '';
    strokes = signature?.style === 'draw' ? signature.value.map(line => [...line]) : [];
    strokePointer = undefined;
    updateSignDialog();
  }

  function updateSignDialog() {
    const drawing = style.value === 'draw';
    savedActions.hidden = !savedSignature;
    $('#handoffTypedField').hidden = drawing;
    $('#handoffDrawField').hidden = !drawing;
    confirm.disabled = drawing ? !strokes.some(line => line.length > 1) : !typed.value.trim();
    drawPad();
  }

  function drawStrokes(ctx, width, height, lines) {
    ctx.lineWidth = Math.max(1, height * .025);
    ctx.lineJoin = ctx.lineCap = 'round';
    ctx.strokeStyle = '#111827';
    for (const line of lines) {
      if (line.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(line[0].x * width, line[0].y * height);
      for (const at of line.slice(1)) ctx.lineTo(at.x * width, at.y * height);
      ctx.stroke();
    }
  }

  function drawPad() {
    const ctx = pad.getContext('2d');
    ctx.clearRect(0, 0, pad.width, pad.height);
    drawStrokes(ctx, pad.width, pad.height, strokes);
  }

  function destination(field) {
    const { viewport, box } = field;
    const bottom = box.bottom * viewport.height;
    const [x, y] = viewport.convertToPdfPoint(box.x * viewport.width, bottom);
    const [rightX, rightY] = viewport.convertToPdfPoint(box.right * viewport.width, bottom);
    const [topX, topY] = viewport.convertToPdfPoint(box.x * viewport.width, box.y * viewport.height);
    return { x, y, rightX, rightY, topX, topY,
      width: Math.hypot(rightX - x, rightY - y),
      height: Math.hypot(topX - x, topY - y),
      rotate: degrees(Math.atan2(rightY - y, rightX - x) * 180 / Math.PI) };
  }

  async function signatureImage(pdf, signature, width, height) {
    const canvas = document.createElement('canvas');
    const scale = Math.min(3, 1500 / Math.max(width, height));
    canvas.width = Math.max(1, Math.ceil(width * scale));
    canvas.height = Math.max(1, Math.ceil(height * scale));
    const ctx = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height;
    if (signature.style === 'type') {
      ctx.font = `italic ${h * .66}px serif`;
      ctx.fillStyle = '#111827';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(signature.value, w * .5, h * .5, w * .94);
    } else {
      const ratio = Math.min(w * .94 / pad.width, h * .9 / pad.height);
      ctx.translate((w - pad.width * ratio) / 2, (h - pad.height * ratio) / 2);
      drawStrokes(ctx, pad.width * ratio, pad.height * ratio, signature.value);
    }
    const image = await pdf.embedPng(await (await toBlob(canvas, 'image/png')).arrayBuffer());
    canvas.width = canvas.height = 0;
    return image;
  }

  async function exportPdf(file) {
    if (!canExport()) throw new Error('Place signature fields or sign every field before exporting.');
    const pdf = await loadPdf(file);
    const form = pdf.getForm();
    const removed = new Set();
    for (const field of fields) {
      if (!isSigning() && field.existing) continue;
      const page = pdf.getPage(field.number - 1);
      const dest = destination(field);
      if (!isSigning()) {
        const minX = Math.min(dest.x, dest.rightX, dest.topX, dest.rightX + dest.topX - dest.x);
        const maxX = Math.max(dest.x, dest.rightX, dest.topX, dest.rightX + dest.topX - dest.x);
        const minY = Math.min(dest.y, dest.rightY, dest.topY, dest.rightY + dest.topY - dest.y);
        const maxY = Math.max(dest.y, dest.rightY, dest.topY, dest.rightY + dest.topY - dest.y);
        const input = form.createTextField(field.name);
        input.addToPage(page, { x: minX, y: minY, width: maxX - minX, height: maxY - minY,
          borderWidth: 1, borderColor: rgb(.23, .45, .8), backgroundColor: rgb(.94, .97, 1) });
      } else {
        if (field.existing && !removed.has(field.name)) {
          form.removeField(form.getTextField(field.name));
          removed.add(field.name);
        }
        const image = await signatureImage(pdf, signatures.get(field), dest.width, dest.height);
        page.drawImage(image, dest);
      }
    }
    return [{
      name: base(file) + (isSigning() ? '-signed.pdf' : '-handoff.pdf'),
      blob: pdfBlob(await savePdf(pdf)),
      note: `${fields.length} ${isSigning() ? 'signature(s)' : 'signature field(s)'}`
    }];
  }

  undo.addEventListener('click', () => {
    if (running || undo.disabled) return;
    const index = fields.findLastIndex(field => !field.existing);
    const [field] = fields.splice(index, 1);
    signatures.delete(field);
    clearOut();
    paintFields();
    update();
  });
  mode.addEventListener('change', () => {
    placing = !isSigning();
    clearOut();
    paintFields();
    update();
  });
  place.addEventListener('click', () => {
    placing = !placing;
    update();
  });
  next.addEventListener('click', () => {
    const unsigned = fields.find(field => !signatures.has(field));
    if (!unsigned) return;
    if (unsigned.number !== currentPage) navigate(unsigned.number);
    else signField(unsigned);
  });
  style.addEventListener('change', updateSignDialog);
  typed.addEventListener('input', updateSignDialog);
  $('#handoffClearPad').addEventListener('click', () => {
    strokes = [];
    strokePointer = undefined;
    updateSignDialog();
  });
  pad.addEventListener('pointerdown', event => {
    if (event.button !== 0 || strokePointer !== undefined) return;
    strokePointer = event.pointerId;
    strokes.push([point(event, pad)]);
    pad.setPointerCapture(event.pointerId);
  });
  pad.addEventListener('pointermove', event => {
    if (event.pointerId !== strokePointer) return;
    strokes.at(-1).push(point(event, pad));
    updateSignDialog();
  });
  function stopStroke(event) {
    if (event.pointerId !== strokePointer) return;
    strokePointer = undefined;
  }
  pad.addEventListener('pointerup', stopStroke);
  pad.addEventListener('lostpointercapture', stopStroke);
  $('#handoffCancel').addEventListener('click', () => dialog.close());
  $('#handoffReuse').addEventListener('click', () => loadSignature(savedSignature));
  $('#handoffForget').addEventListener('click', () => {
    savedSignature = undefined;
    updateSignDialog();
  });
  confirm.addEventListener('click', () => {
    if (!activeField || confirm.disabled) return;
    const signature = style.value === 'type'
      ? { style: 'type', value: typed.value.trim() }
      : { style: 'draw', value: strokes };
    signatures.set(activeField, signature);
    if (remember.checked) savedSignature = signature;
    dialog.close();
    clearOut();
    paintFields();
    update();
  });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    activeField = undefined;
    typed.value = '';
    strokes = [];
    strokePointer = undefined;
    drawPad();
  });

  return { start, reset, showPage, canExport, actionLabel, exportPdf };
})();
