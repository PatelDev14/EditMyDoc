/* Interactive PDF viewer. Loaded after app.js and before the initial tool is selected. */
TOOLS.unshift({
  id: 'viewer', cat: 'Workspace', icon: '▤', name: 'PDF Viewer',
  desc: 'Open a PDF to browse its pages, zoom in, and jump between thumbnails.',
  viewer: true, accept: '.pdf', multi: false, opts: []
}, {
  id: 'organize', cat: 'Workspace', icon: '⇅', name: 'Page organizer',
  desc: 'Select or drag a thumbnail to rearrange pages. Rotate, delete or insert pages, then export a new PDF.',
  viewer: true, organizer: true, accept: '.pdf', multi: false, opts: [],
  actionLabel: 'Export PDF',
  run: ([file]) => pdfViewer.exportPdf(file)
}, {
  id: 'annotate', cat: 'Workspace', icon: '✎', name: 'Annotate PDF',
  desc: 'Add highlights, notes, shapes, and freehand marks directly on a PDF.',
  viewer: true, annotation: true, accept: '.pdf', multi: false, opts: [],
  actionLabel: 'Export PDF',
  run: ([file]) => pdfViewer.exportAnnotations(file)
}, {
  id: 'handoff', cat: 'Workspace', icon: '✍', name: 'Signature handoff',
  desc: 'Place signature fields to send to someone else, or open a handoff PDF to sign it locally.',
  viewer: true, handoff: true, accept: '.pdf', multi: false, opts: [],
  run: ([file]) => signatureHandoff.exportPdf(file)
});

const pdfViewer = (() => {
  const root = $('#viewer');
  const viewport = $('#viewerViewport');
  const thumbs = $('#viewerThumbs');
  const pageInput = $('#viewerPage');
  const zoom = $('#viewerZoom');
  const previous = $('#viewerPrevious');
  const next = $('#viewerNext');

  const organizer = $('#organizerControls');
  const organizerStatus = $('#organizerStatus');
  const filePicker = $('#organizerFile');
  const tasks = new Set();
  let pages = [];
  let history = [];
  let editing = false;
  let annotating = false;
  let handingOff = false;
  let inserting = false;
  let draggedPage;
  let thumbnailVersion = 0;
  let pageNumber = 1;
  let documentVersion = 0;
  let renderVersion = 0;
  let pageRender;
  let displayedPage;
  let observer;
  const thumbnailRenders = new Set();

  function close() {
    documentVersion++;
    renderVersion++;
    resetThumbnails();
    pageRender?.cancel();
    pageRender = undefined;
    for (const task of tasks) task.destroy().catch(console.error);
    tasks.clear();
    pages = [];
    history = [];
    editing = false;
    annotating = false;
    handingOff = false;
    pdfAnnotations.reset();
    signatureHandoff.reset();
    inserting = false;
    draggedPage = undefined;
    organizer.hidden = true;
    organizerStatus.textContent = '';
    displayedPage = undefined;
    root.hidden = true;
    $('#app').classList.remove('pdf-open');
    viewport.removeAttribute('aria-busy');
    viewport.replaceChildren();
  }

  function resetThumbnails() {
    thumbnailVersion++;
    observer?.disconnect();
    thumbnailRenders.forEach(task => task.cancel());
    thumbnailRenders.clear();
    thumbs.replaceChildren();
  }

  function pageViewport(page, entry, scale) {
    const rotation = ((page?.rotate || 0) + entry.rotation) % 360;
    if (page) return page.getViewport({ scale, rotation });
    return rotation % 180
      ? { width: entry.height * scale, height: entry.width * scale }
      : { width: entry.width * scale, height: entry.height * scale };
  }

  function render(page, entry, scale, density) {
    const dimensions = pageViewport(page, entry, scale);
    const canvas = document.createElement('canvas');
    // Bound canvas allocation for unusually large pages and high-DPI displays.
    const ratio = Math.min(density, 8192 / Math.max(dimensions.width, dimensions.height),
      Math.sqrt(12_000_000 / (dimensions.width * dimensions.height)));
    canvas.width = Math.max(1, Math.floor(dimensions.width * ratio));
    canvas.height = Math.max(1, Math.floor(dimensions.height * ratio));
    canvas.style.width = dimensions.width + 'px';
    canvas.style.height = dimensions.height + 'px';
    const context = canvas.getContext('2d');
    if (!page) {
      context.fillStyle = 'white';
      context.fillRect(0, 0, canvas.width, canvas.height);
    }
    const task = page?.render({
      canvasContext: context,
      viewport: dimensions,
      transform: [ratio, 0, 0, ratio, 0, 0]
    });
    return { canvas, task };
  }

  async function renderThumbnail(button, entry, version) {
    let task;
    try {
      const page = await entry.document?.getPage(entry.index + 1);
      if (version !== thumbnailVersion) return;
      const size = pageViewport(page, entry, 1);
      const preview = render(page, entry, Math.min(76 / size.width, 90 / size.height), 1.5);
      task = preview.task;
      if (task) {
        thumbnailRenders.add(task);
        await task.promise;
      }
      if (version !== thumbnailVersion) return;
      preview.canvas.setAttribute('aria-hidden', 'true');
      button.prepend(preview.canvas);
    } catch (error) {
      if (version === thumbnailVersion && error.name !== 'RenderingCancelledException') {
        console.warn('Could not render thumbnail', error);
      }
    } finally {
      if (task) thumbnailRenders.delete(task);
    }
  }

  function createThumbnails() {
    resetThumbnails();
    const version = thumbnailVersion;
    observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting || version !== thumbnailVersion) continue;
        observer.unobserve(entry.target);
        void renderThumbnail(entry.target, pages[Number(entry.target.dataset.page) - 1], version);
      }
    }, { root: thumbs, rootMargin: '100px' });

    const buttons = document.createDocumentFragment();
    for (let number = 1; number <= pages.length; number++) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.page = number;
      button.draggable = editing;
      button.setAttribute('aria-label', 'Page ' + number);
      button.textContent = number;
      buttons.append(button);
      observer.observe(button);
    }
    thumbs.append(buttons);
  }

  async function renderCurrentPage() {
    const entry = pages[pageNumber - 1];
    if (!entry) return;
    const version = ++renderVersion;
    pageRender?.cancel();
    pageRender = undefined;
    viewport.setAttribute('aria-busy', 'true');
    try {
      const page = await entry.document?.getPage(entry.index + 1);
      if (version !== renderVersion) return;
      const size = pageViewport(page, entry, 1);
      const scale = zoom.value === 'fit' || zoom.value === 'page'
        ? fitScale(size)
        : Number(zoom.value) * 96 / 72;
      const { canvas, task } = render(page, entry, scale, Math.min(devicePixelRatio || 1, 2));
      pageRender = task;
      await task?.promise;
      if (version !== renderVersion) return;
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', 'Page ' + pageNumber + ' of ' + pages.length);
      let display = canvas;
      if (annotating) display = pdfAnnotations.showPage(canvas, pageNumber);
      if (handingOff) display = signatureHandoff.showPage(canvas, pageNumber, size);
      viewport.replaceChildren(display);
      if (displayedPage !== entry) viewport.scrollTo(0, 0);
      displayedPage = entry;
      if ($('#status').textContent === 'Opening PDF…') status('');
    } catch (error) {
      if (version === renderVersion) {
        viewport.replaceChildren();
        status('Could not display this page: ' + error.message, 'err');
      }
    } finally {
      if (version === renderVersion) {
        pageRender = undefined;
        viewport.removeAttribute('aria-busy');
      }
    }
  }

  function fitScale(page) {
    const style = getComputedStyle(viewport);
    const horizontalPadding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
    const verticalPadding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    const widthScale = Math.max(1, viewport.clientWidth - horizontalPadding) / page.width;
    if (zoom.value === 'fit') return widthScale;
    const heightScale = Math.max(1, viewport.clientHeight - verticalPadding) / page.height;
    return Math.min(widthScale, heightScale);
  }

  function revealThumbnail(button) {
    const item = button.getBoundingClientRect();
    const rail = thumbs.getBoundingClientRect();
    thumbs.scrollBy(
      Math.min(0, item.left - rail.left) || Math.max(0, item.right - rail.right),
      Math.min(0, item.top - rail.top) || Math.max(0, item.bottom - rail.bottom)
    );
  }

  function goToPage(number) {
    if (!pages.length || inserting) return;
    pageNumber = Math.max(1, Math.min(pages.length, Math.trunc(number) || pageNumber));
    pageInput.value = pageNumber;
    previous.disabled = pageNumber === 1;
    next.disabled = pageNumber === pages.length;
    updateOrganizer();
    thumbs.querySelector('[aria-current]')?.removeAttribute('aria-current');
    const selected = thumbs.querySelector('[data-page="' + pageNumber + '"]');
    selected.setAttribute('aria-current', 'page');
    revealThumbnail(selected);
    void renderCurrentPage();
  }

  async function readPages(file, version) {
    const data = await file.arrayBuffer();
    if (version !== documentVersion) return [];
    const task = loadPdfJs(data);
    tasks.add(task);
    try {
      const pdf = await task.promise;
      if (!pdf.numPages) throw new Error('This PDF has no pages.');
      return Array.from({ length: pdf.numPages }, (_, index) => ({
        document: pdf, file, index, rotation: 0
      }));
    } catch (error) {
      if (tasks.delete(task)) await task.destroy().catch(console.error);
      throw error;
    }
  }

  async function open(file, selectedTool) {
    close();
    const version = documentVersion;
    status('Opening PDF…');
    try {
      const loaded = await readPages(file, version);
      if (version !== documentVersion) return;
      pages = loaded;
      editing = Boolean(selectedTool.organizer);
      annotating = Boolean(selectedTool.annotation);
      handingOff = Boolean(selectedTool.handoff);
      if (handingOff) {
        await signatureHandoff.start(loaded[0].document, () => version === documentVersion, goToPage);
        if (version !== documentVersion) return;
        renderList();
      }
      if (annotating) pdfAnnotations.start();
      organizer.hidden = !editing;
      zoom.value = 'page';
      $('#app').classList.add('pdf-open');
      $('#viewerFilename').textContent = file.name;
      root.hidden = false;
      refreshPages(1);
      if (editing) renderList();
    } catch (error) {
      if (version !== documentVersion) return;
      close();
      status(error.name === 'PasswordException'
        ? 'This PDF is password-protected. Open a copy without a password.'
        : 'Could not open PDF: ' + error.message, 'err');
    }
  }

  function refreshPages(number) {
    draggedPage = undefined;
    pageInput.max = pages.length;
    $('#viewerCount').textContent = '/ ' + pages.length;
    createThumbnails();
    goToPage(number);
  }

  function updateOrganizer() {
    if (!editing) return;
    $('#organizerEarlier').disabled = inserting || pageNumber <= 1;
    $('#organizerLater').disabled = inserting || pageNumber >= pages.length;
    $('#organizerDelete').disabled = inserting || pages.length <= 1;
    $('#organizerUndo').disabled = inserting || !history.length;
    for (const id of ['#organizerRotate', '#organizerBlank', '#organizerInsert']) $(id).disabled = inserting;
  }

  function editPages(nextPages, number, message) {
    history.push({ pages, pageNumber });
    pages = nextPages;
    refreshPages(number);
    clearOut();
    organizerStatus.textContent = message;
  }

  function movePage(from, to) {
    if (!canExport() || running || from === to || from < 1 || from > pages.length ||
        to < 1 || to > pages.length) return;
    const nextPages = [...pages];
    const [page] = nextPages.splice(from - 1, 1);
    nextPages.splice(to - 1, 0, page);
    editPages(nextPages, to, `Moved page ${from} to position ${to}.`);
  }

  function undoEdit() {
    if (!canExport() || running || !history.length) return;
    const previous = history.pop();
    pages = previous.pages;
    refreshPages(previous.pageNumber);
    clearOut();
    organizerStatus.textContent = 'Last edit undone.';
  }

  function insertPages(newPages, message) {
    const nextPages = [...pages];
    nextPages.splice(pageNumber, 0, ...newPages);
    editPages(nextPages, pageNumber + 1, message);
  }

  async function insertPdf(file) {
    if (!canExport() || running) return;
    if (!isPdf(file)) {
      organizerStatus.textContent = 'Choose a PDF to insert.';
      return;
    }
    const version = documentVersion;
    inserting = true;
    updateOrganizer();
    renderList();
    organizerStatus.textContent = 'Opening PDF to insert…';
    try {
      const added = await readPages(file, version);
      if (version !== documentVersion) return;
      inserting = false;
      insertPages(added, `Inserted ${added.length} page(s).`);
    } catch (error) {
      if (version !== documentVersion) return;
      organizerStatus.textContent = 'Could not insert this PDF: ' + error.message;
    } finally {
      if (version === documentVersion) {
        inserting = false;
        updateOrganizer();
        renderList();
      }
    }
  }

  function canExport() {
    return editing && pages.length > 0 && !inserting;
  }

  async function exportPdf(file) {
    if (!canExport()) throw new Error('Open a PDF and wait for it to finish loading.');
    const output = await PDFDocument.create();
    const groups = new Map();
    for (const entry of pages) {
      if (!entry.file) continue;
      if (!groups.has(entry.file)) groups.set(entry.file, []);
      groups.get(entry.file).push(entry);
    }
    const copied = new Map();
    for (const [source, entries] of groups) {
      const document = await loadPdf(source);
      const copies = await output.copyPages(document, entries.map(entry => entry.index));
      entries.forEach((entry, index) => copied.set(entry, copies[index]));
    }
    for (const entry of pages) {
      const page = entry.file ? output.addPage(copied.get(entry)) : output.addPage([entry.width, entry.height]);
      page.setRotation(degrees(((page.getRotation().angle + entry.rotation) % 360 + 360) % 360));
    }
    return [{ name: base(file) + '-organized.pdf', blob: pdfBlob(await savePdf(output)), note: pages.length + ' page(s)' }];
  }

  function exportAnnotations(file) {
    return pdfAnnotations.exportPdf(file, number => pages[number - 1].document.getPage(number));
  }

  $('#organizerEarlier').addEventListener('click', () => movePage(pageNumber, pageNumber - 1));
  $('#organizerLater').addEventListener('click', () => movePage(pageNumber, pageNumber + 1));
  $('#organizerRotate').addEventListener('click', () => {
    if (!canExport() || running) return;
    const nextPages = [...pages];
    const entry = nextPages[pageNumber - 1];
    nextPages[pageNumber - 1] = { ...entry, rotation: (entry.rotation + 90) % 360 };
    editPages(nextPages, pageNumber, 'Rotated selected page clockwise.');
  });
  $('#organizerDelete').addEventListener('click', () => {
    if (!canExport() || running || pages.length <= 1) return;
    editPages(pages.filter((_, index) => index !== pageNumber - 1), pageNumber, 'Deleted selected page.');
  });
  $('#organizerBlank').addEventListener('click', async () => {
    if (!canExport() || running) return;
    const entry = pages[pageNumber - 1];
    const version = documentVersion;
    try {
      const page = await entry.document?.getPage(entry.index + 1);
      if (version !== documentVersion || !canExport() || running || pages[pageNumber - 1] !== entry) return;
      const { width, height } = pageViewport(page, entry, 1);
      insertPages([{ width, height, rotation: 0 }], 'Inserted a blank page.');
    } catch (error) {
      if (version === documentVersion) organizerStatus.textContent = 'Could not insert a blank page: ' + error.message;
    }
  });
  $('#organizerInsert').addEventListener('click', () => filePicker.click());
  filePicker.addEventListener('change', () => {
    const file = filePicker.files[0];
    filePicker.value = '';
    if (file) void insertPdf(file);
  });
  $('#organizerUndo').addEventListener('click', undoEdit);

  previous.addEventListener('click', () => goToPage(pageNumber - 1));
  next.addEventListener('click', () => goToPage(pageNumber + 1));
  pageInput.addEventListener('change', () => goToPage(pageInput.valueAsNumber));
  zoom.addEventListener('change', renderCurrentPage);
  root.addEventListener('dragover', event => {
    if (event.dataTransfer.types.includes('Files')) event.preventDefault();
  });
  root.addEventListener('drop', event => {
    if (!event.dataTransfer.files.length) return;
    event.preventDefault();
    addFiles(event.dataTransfer.files);
  });
  thumbs.addEventListener('click', event => {
    const button = event.target.closest('button[data-page]');
    if (button) goToPage(Number(button.dataset.page));
  });
  thumbs.addEventListener('dragstart', event => {
    const button = event.target.closest('button[data-page]');
    if (!button || !canExport() || running) return;
    draggedPage = Number(button.dataset.page);
    event.dataTransfer.setData('text/plain', String(draggedPage));
    event.dataTransfer.effectAllowed = 'move';
  });
  thumbs.addEventListener('dragover', event => {
    if (!draggedPage || !event.target.closest('button[data-page]')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
  });
  thumbs.addEventListener('drop', event => {
    const target = event.target.closest('button[data-page]');
    if (!draggedPage || !target) return;
    event.preventDefault();
    movePage(draggedPage, Number(target.dataset.page));
    draggedPage = undefined;
  });
  thumbs.addEventListener('dragend', () => { draggedPage = undefined; });
  viewport.addEventListener('mousedown', event => {
    if (event.button !== 0 || !(event.target instanceof HTMLCanvasElement)) return;
    // Let the document receive keyboard navigation without revealing its top edge.
    event.preventDefault();
    viewport.focus({ preventScroll: true });
  });
  document.addEventListener('keydown', event => {
    if (root.hidden || sidebarOpen || running || $('#resultPreview').open || $('#handoffSign').open) return;
    if ((editing || annotating) && (event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'z' &&
        !event.target.closest?.('input, select, textarea, [contenteditable]')) {
      if (editing ? !history.length : !pdfAnnotations.hasMarks()) return;
      event.preventDefault();
      if (editing) undoEdit();
      else pdfAnnotations.undo();
      return;
    }
    const step = pdfPageKeyStep(event);
    if (!step) return;
    event.preventDefault();
    goToPage(pageNumber + step);
  });
  let availableWidth;
  let availableHeight;
  new ResizeObserver(() => {
    const width = viewport.clientWidth;
    const height = viewport.clientHeight;
    if (width === availableWidth && height === availableHeight) return;
    availableWidth = width;
    availableHeight = height;
    if (width && height && (zoom.value === 'fit' || zoom.value === 'page')) void renderCurrentPage();
  }).observe(viewport);

  return { open, close, canExport, exportPdf, exportAnnotations };
})();
