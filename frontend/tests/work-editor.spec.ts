import { expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import type { SceneIR, TextNode, TextStyle } from '@lumina/scene-core';
import type { WorkEditorState } from '../src/works/scene-edit';

function editableScene(sourceText = '纵横家思想') {
  const style = {
    fontFamily: 'Arial', fontSize: 24, fontWeight: '400', fontStyle: 'normal',
    color: '#1f2933', letterSpacing: 0, decoration: 'none',
  };
  const width = 800;
  const height = 450;
  const textWidth = Math.max(90, sourceText.length * 24);
  return {
    schemaVersion: '0.4.0',
    source: { htmlHash: 'a'.repeat(64), cssHash: 'b'.repeat(64), converterVersion: 'dom-canvas-0.4.4' },
    environment: { chromium: 'test', platform: 'test', locale: 'zh-CN', timezone: 'Asia/Shanghai', dpr: 1, fontSignature: 'c'.repeat(64) },
    page: { width, height, background: '#ffffff' },
    nodes: [
      { id: 'root', sourcePath: 'main', kind: 'group', tagName: 'div', frame: { x: 0, y: 0, width, height }, opacity: 1, clip: null },
      { id: 'box', sourcePath: 'main/box', kind: 'group', tagName: 'div', frame: { x: 120, y: 100, width: 360, height: 120 }, opacity: 1, clip: null },
      { id: 'background', sourcePath: 'main/box', kind: 'shape', frame: { x: 120, y: 100, width: 360, height: 120 }, fill: '#eef4f1', radii: [0, 0, 0, 0], borders: [{ width: 0, color: '#000000', style: 'none' }, { width: 0, color: '#000000', style: 'none' }, { width: 0, color: '#000000', style: 'none' }, { width: 0, color: '#000000', style: 'none' }], shadows: [] },
      { id: 'text', sourcePath: 'main/box/text', kind: 'text', frame: { x: 136, y: 108, width: textWidth, height: 30 }, text: { ownerId: 'box', sourceText, paragraphs: [{ runs: [{ id: 'text_run', sourceStart: 0, sourceEnd: sourceText.length, style }] }], lines: [{ frame: { x: 136, y: 108, width: textWidth, height: 30 }, baseline: 132, fragments: [{ runId: 'text_run', sourceStart: 0, sourceEnd: sourceText.length, displayText: sourceText, frame: { x: 136, y: 108, width: textWidth, height: 30 }, baseline: 132, measuredWidth: textWidth }] }] } },
    ],
    paintOps: [{ op: 'begin', nodeId: 'root' }, { op: 'begin', nodeId: 'box' }, { op: 'draw', nodeId: 'background' }, { op: 'draw', nodeId: 'text' }, { op: 'end', nodeId: 'box' }, { op: 'end', nodeId: 'root' }],
    assets: [],
    textInventory: [{ sourcePath: 'main/box/text', sourceText, nodeId: 'text', reason: null, target: { kind: 'text', nodeId: 'text' } }],
    diagnostics: [],
  };
}

function imageScene() {
  const scene = editableScene('资源页面');
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const assetId = 'asset-pixel';
  scene.nodes.push({ id: 'image', sourcePath: 'main/image', kind: 'image', frame: { x: 520, y: 80, width: 180, height: 180 }, assetId });
  scene.paintOps.splice(scene.paintOps.length - 1, 0, { op: 'draw', nodeId: 'image' });
  scene.assets.push({ id: assetId, mediaType: 'image/png', sha256: createHash('sha256').update(bytes).digest('hex'), byteLength: bytes.length, width: 1, height: 1, file: 'pixel.png', coveredNodeIds: ['image'], bakedEffects: [] });
  return { scene, bytes };
}

function whitespaceScene() {
  const sourceText = '\n        两种结盟策略\n      ';
  const visibleText = '两种结盟策略';
  const scene = editableScene(sourceText);
  const box = scene.nodes.find((node) => node.id === 'box');
  const text = scene.nodes.find((node): node is Extract<typeof scene.nodes[number], { kind: 'text' }> => node.id === 'text' && node.kind === 'text');
  if (!box || box.kind !== 'group' || !text) throw new Error('Whitespace fixture is incomplete');
  box.frame = { x: 120, y: 100, width: 360, height: 24 };
  text.frame = { x: 136, y: 104, width: visibleText.length * 16, height: 16 };
  text.text.sourceText = sourceText;
  text.text.paragraphs[0].runs[0].style = { ...text.text.paragraphs[0].runs[0].style, fontSize: 16 };
  text.text.lines = [{
    frame: text.frame,
    baseline: 118,
    fragments: [{
      runId: 'text_run', sourceStart: 9, sourceEnd: 9 + visibleText.length,
      displayText: visibleText, frame: text.frame, baseline: 118, measuredWidth: text.frame.width,
    }],
  }];
  scene.textInventory[0].sourceText = sourceText;
  return { scene, visibleText };
}

function siblingConstrainedTextScene() {
  const bodyText = '服务既有权力目标时，未必能保护弱势者';
  const scene = editableScene(bodyText);
  const owner = scene.nodes.find((node) => node.id === 'box');
  const body = scene.nodes.find((node) => node.id === 'text');
  if (!owner || owner.kind !== 'group' || !body || body.kind !== 'text')
    throw new Error('Sibling-constrained text fixture is incomplete');

  owner.frame = { x: 425, y: 160, width: 320, height: 64 };
  const style = { ...body.text.paragraphs[0].runs[0].style, fontSize: 20 };
  const firstLineText = bodyText.slice(0, 12);
  const secondLineText = bodyText.slice(12);
  const firstLine = {
    x: 505, y: 184, width: 240, height: 20,
  };
  const secondLine = {
    x: 425, y: 206, width: 48, height: 20,
  };
  body.frame = { x: 425, y: 184, width: 320, height: 42 };
  body.text = {
    ownerId: 'box',
    sourceText: bodyText,
    paragraphs: [{ runs: [{ id: 'text_run', sourceStart: 0, sourceEnd: bodyText.length, style }] }],
    lines: [
      {
        frame: firstLine,
        baseline: 200,
        fragments: [{ runId: 'text_run', sourceStart: 0, sourceEnd: firstLineText.length, displayText: firstLineText, frame: firstLine, baseline: 200, measuredWidth: 240 }],
      },
      {
        frame: secondLine,
        baseline: 222,
        fragments: [{ runId: 'text_run', sourceStart: firstLineText.length, sourceEnd: bodyText.length, displayText: secondLineText, frame: secondLine, baseline: 222, measuredWidth: 120 }],
      },
    ],
  };
  body.text.ownerId = 'box';

  const labelStyle = { ...style, color: '#b28b42' };
  const labelText = '权力导向';
  const dividerText = '｜';
  const makeSibling = (id: string, sourcePath: string, text: string, frame: { x: number; y: number; width: number; height: number }) => ({
    id,
    sourcePath,
    kind: 'text' as const,
    frame,
    text: {
      ownerId: 'box',
      sourceText: text,
      paragraphs: [{ runs: [{ id: `${id}_run`, sourceStart: 0, sourceEnd: text.length, style: labelStyle }] }],
      lines: [{ frame, baseline: frame.y + 20, fragments: [{ runId: `${id}_run`, sourceStart: 0, sourceEnd: text.length, displayText: text, frame, baseline: frame.y + 20, measuredWidth: text === labelText ? 80 : 20 }] }],
    },
  });
  scene.nodes.push(
    makeSibling('label', 'main/box/label', labelText, { x: 425, y: 164, width: 64, height: 20 }),
    makeSibling('divider', 'main/box/divider', dividerText, { x: 489, y: 164, width: 16, height: 20 }),
  );
  const bodyDraw = scene.paintOps.findIndex((op) => op.op === 'draw' && op.nodeId === 'text');
  scene.paintOps.splice(bodyDraw, 0, { op: 'draw', nodeId: 'label' }, { op: 'draw', nodeId: 'divider' });
  scene.textInventory = [
    { sourcePath: 'main/box/label', sourceText: labelText, nodeId: 'label', reason: null, target: { kind: 'text', nodeId: 'label' } },
    { sourcePath: 'main/box/divider', sourceText: dividerText, nodeId: 'divider', reason: null, target: { kind: 'text', nodeId: 'divider' } },
    { sourcePath: 'main/box/text', sourceText: bodyText, nodeId: 'text', reason: null, target: { kind: 'text', nodeId: 'text' } },
  ];
  return { scene, bodyText };
}

function multilineClusterScene(): SceneIR {
  const scene = editableScene('placeholder') as unknown as SceneIR;
  const owner = scene.nodes.find((node) => node.id === 'box');
  if (!owner || owner.kind !== 'group') throw new Error('Text owner is missing');
  owner.frame = { x: 585, y: 155, width: 140, height: 110 };

  const baseStyle = scene.nodes.find((node) => node.kind === 'text') as TextNode;
  const style: TextStyle = { ...baseStyle.text.paragraphs[0].runs[0].style, fontSize: 13 };
  const members = [
    { id: 'yes', text: '是', x: 601, y: 209.203, baseline: 224.203, color: '#38d6c3' },
    { id: 'yes-value', text: '：完成', x: 614, y: 209.203, baseline: 224.203, color: '#c5d0dc' },
    { id: 'no', text: '否', x: 601, y: 228.047, baseline: 243.047, color: '#e8c46f' },
    { id: 'no-value', text: '：修订计划', x: 614, y: 228.047, baseline: 243.047, color: '#c5d0dc' },
  ] satisfies { id: string; text: string; x: number; y: number; baseline: number; color: string }[];
  const textNodes: TextNode[] = members.map((member) => {
    const runId = `${member.id}-run`;
    const frame = { x: member.x, y: member.y, width: member.text.length * 13, height: 19 };
    const memberStyle = { ...style, color: member.color };
    return {
      id: member.id,
      sourcePath: `main/box/${member.id}`,
      kind: 'text',
      frame,
      text: {
        ownerId: 'box',
        sourceText: member.text,
        paragraphs: [{ runs: [{ id: runId, sourceStart: 0, sourceEnd: member.text.length, style: memberStyle }] }],
        lines: [{
          frame,
          baseline: member.baseline,
          fragments: [{
            runId, sourceStart: 0, sourceEnd: member.text.length, displayText: member.text,
            frame, baseline: member.baseline, measuredWidth: frame.width,
          }],
        }],
      },
    };
  });

  scene.nodes = scene.nodes.filter((node) => node.kind !== 'text').concat(textNodes);
  scene.paintOps = scene.paintOps.flatMap((operation) =>
    operation.op === 'draw' && operation.nodeId === baseStyle.id
      ? textNodes.map((node) => ({ op: 'draw' as const, nodeId: node.id }))
      : operation,
  );
  scene.textInventory = textNodes.map((node) => ({
    sourcePath: node.sourcePath,
    sourceText: node.text.sourceText,
    nodeId: node.id,
    reason: null,
    target: { kind: 'text' as const, nodeId: node.id },
  }));
  return scene;
}

async function mockHistoryWork(page: Page, scenes: unknown[]) {
  const pages = scenes.map((scene, index) => ({
    id: `history-${index + 1}`, position: index + 1, title: `历史第 ${index + 1} 页`,
    scene: scene as SceneIR, editor: { version: 2, text: {}, clusters: {} } as WorkEditorState,
  }));
  let name = '历史测试';
  let revision = 1;
  const beforeSave: { wait?: () => Promise<void> } = {};
  const exportControl = { finish: false, requests: [] as { revision: number; title: string; x: number }[] };
  const savedPages: string[] = [];
  const exportRecord = () => ({
    id: 'history-export', status: exportControl.finish ? 'SUCCEEDED' : 'QUEUED', work_revision: exportControl.requests[0]?.revision,
    error: null, download_url: '/api/v1/exports/history-export/file', filename: '历史测试.pptx',
  });
  await page.route('**/api/v1/exports/history-export**', (route) => route.request().url().endsWith('/file')
    ? route.fulfill({ body: 'pptx', contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' })
    : route.fulfill({ json: exportRecord() }));
  const work = () => ({
    id: 'history', name, type: 'presentation', revision, page_count: pages.length, latest_export: null,
    pages: pages.map(({ id, position, title }) => ({ id, position, title })),
  });
  await page.route('**/api/v1/works/history**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/exports')) {
      const version = request.postDataJSON().expected_revision;
      expect(version).toBe(revision);
      exportControl.requests.push({ revision, title: name, x: pages[0].scene.nodes.find(({ id }) => id === 'box')!.frame.x });
      return route.fulfill({ status: 202, json: exportRecord() });
    }
    const entry = pages.find(({ id }) => path.endsWith('/' + id));
    if (entry) {
      if (request.method() === 'PUT') {
        const body = request.postDataJSON();
        expect(body.base_revision).toBe(revision);
        savedPages.push(entry.id);
        await beforeSave.wait?.();
        entry.scene = body.scene;
        entry.editor = body.editor;
        revision++;
        return route.fulfill({ json: { work_revision: revision, editor: entry.editor } });
      }
      return route.fulfill({ json: entry });
    }
    if (request.method() === 'PATCH') {
      const body = request.postDataJSON();
      expect(body.base_revision).toBe(revision);
      name = body.name;
      revision++;
    }
    return route.fulfill({ json: work() });
  });
  await page.goto('/edit/history');
  return { pages, beforeSave, savedPages, exportControl };
}

async function historyCanvasPoint(page: Page, x: number, y: number) {
  const canvas = page.getByLabel('作品页面预览');
  await expect.poll(() => canvas.evaluate((element: HTMLCanvasElement) =>
    element.getContext('2d')!.getImageData(1, 1, 1, 1).data[3],
  )).toBe(255);
  const bounds = (await canvas.boundingBox())!;
  return { x: bounds.x + x * bounds.width / 800, y: bounds.y + y * bounds.height / 450 };
}

test('undoes a confirmed IME edit and groups adjacent typing in a text box', async ({ page }) => {
  await mockHistoryWork(page, [editableScene()]);
  const box = await historyCanvasPoint(page, 160, 112);
  await page.mouse.dblclick(box.x, box.y);
  const input = page.getByRole('textbox', { name: '文字内容' });
  await input.press('End');
  const client = await page.context().newCDPSession(page);
  await client.send('Input.imeSetComposition', { text: 'ceshi', selectionStart: 5, selectionEnd: 5 });
  await expect(input).toHaveValue('纵横家思想ceshi');
  await expect(page.getByRole('button', { name: '保存', exact: true })).toBeDisabled();
  await client.send('Input.insertText', { text: '测试' });
  await expect(input).toHaveValue('纵横家思想测试');
  await input.press('Control+z');
  await expect(input).toHaveValue('纵横家思想');
  await expect(input).toBeFocused();
  await expect.poll(() => input.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(5);
  await input.press('Control+Shift+z');
  await expect(input).toHaveValue('纵横家思想测试');
  await input.pressSequentially('abc');
  await input.press('Control+z');
  await expect(input).toHaveValue('纵横家思想测试');
  await input.press('Control+z');
  await expect(input).toHaveValue('纵横家思想');
  await input.press('End');
  await input.press('Enter');
  await expect(input).toHaveValue('纵横家思想\n');
  await input.press('Control+z');
  await expect(input).toHaveValue('纵横家思想');
  await input.press('Control+y');
  await expect(input).toHaveValue('纵横家思想\n');
});

test('restores a text cluster, its range direction, and the next edit after undo', async ({ page }) => {
  await mockHistoryWork(page, [multilineClusterScene()]);
  const box = await historyCanvasPoint(page, 617, 217);
  await page.mouse.dblclick(box.x, box.y);
  const input = page.getByRole('textbox', { name: '文字内容' });
  const read = () => input.evaluate((el) => el.innerText);
  const original = await read();
  await input.evaluate((el) => {
    const node = el.querySelectorAll('[data-node-id]')[1].firstChild!;
    window.getSelection()!.setBaseAndExtent(node, 2, node, 0);
  });
  await page.keyboard.insertText('待办');
  await expect.poll(read).not.toBe(original);
  const edited = await read();
  const undo = page.getByRole('button', { name: '撤销', exact: true });
  const redo = page.getByRole('button', { name: '重做', exact: true });
  await undo.click();
  await expect.poll(read).toBe(original);
  await expect(input).toBeFocused();
  expect(await input.evaluate(() => {
    const selection = window.getSelection()!;
    return [selection.direction, selection.toString()];
  })).toEqual(['backward', '：完']);
  await input.evaluate((el) => el.dispatchEvent(new InputEvent('beforeinput', {
    bubbles: true, cancelable: true, inputType: 'historyRedo',
  })));
  await expect.poll(read).toBe(edited);
  await input.press('Control+z');
  await expect.poll(read).toBe(original);
  await page.keyboard.insertText('完成');
  await expect(redo).toBeDisabled();
  await expect.poll(read).not.toBe(edited);
});

test('undoes across pages and keeps a late save from replacing the restored content', async ({ page }) => {
  const fixture = await mockHistoryWork(page, [editableScene(), editableScene()]);
  const select = async () => {
    const point = await historyCanvasPoint(page, 155, 112);
    await page.mouse.click(point.x, point.y);
  };
  const canvas = page.getByRole('group', { name: '作品编辑画布' });
  const selected = page.getByTestId('scene-selection');
  const save = page.getByRole('button', { name: '保存', exact: true });
  let releaseSave = () => {};
  const waitForSave = new Promise<void>((resolve) => { releaseSave = resolve; });
  await select();
  const original = (await selected.boundingBox())!.x;
  await canvas.press('ArrowRight');
  await canvas.press('ArrowRight');
  const next = (await selected.boundingBox())!.x;
  expect(next).toBeGreaterThan(original);
  await page.getByRole('button', { name: /历史第 2 页/ }).click();
  await select();
  await canvas.press('Shift+ArrowLeft');
  fixture.beforeSave.wait = () => waitForSave;
  await save.click();
  await expect.poll(() => fixture.savedPages).toEqual(['history-1', 'history-2']);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await expect(page.getByText('第 1 页 · 历史第 1 页')).toBeVisible();
  await expect.poll(async () => (await selected.boundingBox())!.x).toBeCloseTo(original, 1);
  releaseSave();
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.getByText('已保存 · v5')).toBeVisible();
  expect(fixture.savedPages).toEqual(['history-1', 'history-2', 'history-1', 'history-2']);
  expect(fixture.pages.map(({ scene }) => scene.nodes.find(({ id }) => id === 'box')!.frame.x)).toEqual([120, 120]);
  await canvas.press('Control+y');
  await expect.poll(async () => (await selected.boundingBox())!.x).toBeCloseTo(next, 1);
  await canvas.press('Control+y');
  await expect(page.getByText('第 2 页 · 历史第 2 页')).toBeVisible();
});

test('exports the undo state selected at click time while editing continues', async ({ page }) => {
  const fixture = await mockHistoryWork(page, [editableScene()]);
  const title = page.getByRole('textbox', { name: '作品名称' });
  await title.fill('改名之后');
  const point = await historyCanvasPoint(page, 155, 112);
  await page.mouse.click(point.x, point.y);
  const canvas = page.getByRole('group', { name: '作品编辑画布' });
  await canvas.press('ArrowRight');
  await canvas.press('Control+z');
  await canvas.press('Control+z');
  await expect(title).toHaveValue('历史测试');
  await canvas.press('Control+y');
  await expect(title).toHaveValue('改名之后');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出并下载 PPTX' }).click();
  await expect.poll(() => fixture.exportControl.requests).toEqual([{ revision: 2, title: '改名之后', x: 120 }]);
  await canvas.press('Control+y');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByText('已保存 · v3')).toBeVisible();
  fixture.exportControl.finish = true;
  expect((await download).suggestedFilename()).toBe('历史测试.pptx');
  expect(fixture.pages[0].scene.nodes.find(({ id }) => id === 'box')!.frame.x).toBe(121);
});

test('preserves padded text anchors while editing, aligning, dragging and reopening', async ({ page }) => {
  const savedNames: string[] = [];
  const exportRevisions: number[] = [];
  let revision = 1;
  let savedName = '纵横家思想';
  const work = () => ({
    id: 'work-preview',
    name: savedName,
    type: 'presentation',
    revision,
    page_count: 1,
    pages: [{ id: 'work-page-1', position: 1, title: '思想体系' }],
    latest_export: null,
  });
  let savedScene = editableScene();
  let savedEditor = {
    version: 1,
    text: {} as Record<string, {
      align: 'left' | 'center' | 'right';
      box: { x: number; y: number; width: number; height: number };
      baseline: number;
    }>,
  };
  const completedExport = {
    id: 'export-work-1',
    status: 'SUCCEEDED',
    work_revision: 2,
    error: null,
    download_url: '/api/v1/exports/export-work-1/file',
    filename: '纵横家思想.pptx',
  };

  await page.clock.install();
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'GET' && path === '/api/v1/works')
      return route.fulfill({ json: [work()] });
    if (request.method() === 'GET' && path === '/api/v1/works/work-preview')
      return route.fulfill({ json: work() });
    if (request.method() === 'GET' && path === '/api/v1/works/work-preview/pages/work-page-1')
      return route.fulfill({ json: { ...work().pages[0], scene_hash: 'd'.repeat(64), scene: savedScene, editor: savedEditor } });
    if (request.method() === 'PUT' && path === '/api/v1/works/work-preview/pages/work-page-1') {
      const body = request.postDataJSON() as { base_revision: number; scene: typeof savedScene; editor: typeof savedEditor };
      expect(body.base_revision).toBe(revision);
      savedScene = body.scene;
      savedEditor = body.editor;
      revision += 1;
      return route.fulfill({ json: { work_revision: revision, page_id: 'work-page-1', scene_hash: 'e'.repeat(64), editor: savedEditor, saved_at: new Date().toISOString() } });
    }
    if (request.method() === 'PATCH' && path === '/api/v1/works/work-preview') {
      const body = request.postDataJSON() as { name: string; base_revision: number };
      expect(body.base_revision).toBe(revision);
      revision += 1;
      savedName = body.name;
      savedNames.push(body.name);
      return route.fulfill({ json: { ...work(), name: body.name } });
    }
    if (request.method() === 'POST' && path === '/api/v1/works/work-preview/exports') {
      const body = request.postDataJSON() as { expected_revision: number };
      exportRevisions.push(body.expected_revision);
      return route.fulfill({ status: 202, json: { ...completedExport, work_revision: body.expected_revision } });
    }
    if (request.method() === 'GET' && path === '/api/v1/exports/export-work-1/file')
      return route.fulfill({ body: 'pptx', contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' });
    throw new Error(`Unexpected request: ${request.method()} ${path}`);
  });

  await page.goto('/edit/work-preview');
  await expect(page.getByLabel('作品名称')).toHaveValue('纵横家思想');
  await expect(page.getByRole('button', { name: /思想体系/ })).toBeVisible();
  await expect(page.locator('.work-canvas-host canvas')).toBeVisible();
  const host = page.locator('.work-canvas-host');
  const bounds = await host.boundingBox();
  expect(bounds).not.toBeNull();
  const clickText = () => page.mouse.dblclick(bounds!.x + bounds!.width * 0.2, bounds!.y + bounds!.height * 0.25);
  const canvas = host.locator('canvas');
  const selection = page.getByTestId('scene-selection');
  const editor = page.getByLabel('文字内容');
  const at = (x: number, y: number) => ({
    x: bounds!.x + x * bounds!.width / 800,
    y: bounds!.y + y * bounds!.height / 450,
  });
  const textPoint = at(160, 112.5);
  const backgroundPoint = at(450, 190);
  const pixels = async () => {
    const image = await canvas.evaluate(element => (element as HTMLCanvasElement).toDataURL());
    return createHash('sha256').update(image).digest('hex');
  };
  await expect.poll(() => canvas.evaluate(element =>
    (element as HTMLCanvasElement).getContext('2d')!.getImageData(1, 1, 1, 1).data[3],
  )).toBe(255);
  await page.mouse.move(bounds!.x + bounds!.width * 0.2, bounds!.y + bounds!.height * 0.25);
  await expect(host).toHaveAttribute('data-selection-state', 'hovered');
  await expect(page.getByTestId('scene-hover')).toHaveCSS('border-top-style', 'dashed');
  await expect(host).toHaveCSS('cursor', 'grab');
  await page.mouse.move(bounds!.x + bounds!.width * 0.95, bounds!.y + bounds!.height * 0.95);
  await expect(page.getByTestId('scene-hover')).toHaveCount(0);
  await page.mouse.click(bounds!.x + bounds!.width * 0.2, bounds!.y + bounds!.height * 0.25);
  await expect(page.getByTestId('scene-selection')).toBeVisible();
  await expect(host).toHaveAttribute('data-selection-state', 'selected');
  await expect(page.getByTestId('scene-selection-status'))
    .toHaveText('已选中文本对象。再次单击文字，或按 Enter/F2 编辑。');
  await expect(page.getByLabel('文字内容')).toBeHidden();
  const initial = await pixels();
  const originalFrame = (await selection.boundingBox())!;
  expect((originalFrame.x - bounds!.x) / (bounds!.width / 800)).toBeCloseTo(120, 0);
  await page.mouse.click(backgroundPoint.x, backgroundPoint.y);
  expect(await selection.boundingBox()).toEqual(originalFrame);
  await page.mouse.click(textPoint.x, textPoint.y);
  await expect(host).toHaveAttribute('data-selection-state', 'editing');
  await expect(page.getByTestId('scene-selection-status')).toHaveText('正在编辑文本。按 Escape 返回对象选择。');
  await expect(editor).toBeFocused();
  const caret = await editor.evaluate((input: HTMLTextAreaElement) => input.selectionStart);
  expect(caret).toBeGreaterThan(0);
  expect(caret).toBeLessThan('纵横家思想'.length);
  await page.keyboard.press('Escape');
  await expect(host).toBeFocused();
  await expect(host).toHaveAttribute('data-selection-state', 'selected');
  await expect(selection).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(host).toHaveAttribute('data-selection-state', 'idle');
  await expect(selection).toHaveCount(0);

  await page.mouse.move(backgroundPoint.x, backgroundPoint.y);
  await page.mouse.down();
  await expect(host).toHaveAttribute('data-gesture', 'pressed');
  await expect(host).toHaveCSS('cursor', 'grab');
  await page.mouse.move(backgroundPoint.x + 3, backgroundPoint.y);
  await page.mouse.up();
  expect(await selection.boundingBox()).toEqual(originalFrame);
  await expect(page.getByRole('button', { name: '保存' })).toBeDisabled();

  await page.mouse.move(backgroundPoint.x, backgroundPoint.y);
  await page.mouse.down();
  await page.mouse.move(backgroundPoint.x + 20, backgroundPoint.y + 10);
  await expect(host).toHaveAttribute('data-gesture', 'dragging');
  await expect(host).toHaveAttribute('data-selection-state', 'selected');
  await expect(host).toHaveCSS('cursor', 'grabbing');
  expect((await selection.boundingBox())!.x).toBeCloseTo(originalFrame.x + 20, 0);
  await expect(page.getByRole('button', { name: '保存' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await page.mouse.up();
  expect(await selection.boundingBox()).toEqual(originalFrame);
  await expect.poll(pixels).toBe(initial);

  await page.keyboard.press('Shift+ArrowRight');
  expect((await selection.boundingBox())!.x).toBeCloseTo(originalFrame.x + 10 * bounds!.width / 800, 0);
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('ArrowDown');
  expect((await selection.boundingBox())!.y).toBeCloseTo(originalFrame.y + bounds!.height / 450, 0);
  await page.keyboard.press('ArrowUp');
  await expect(page.getByRole('button', { name: '保存' })).toBeDisabled();
  await page.mouse.click(bounds!.x + bounds!.width * 0.95, bounds!.y + bounds!.height * 0.95);
  await expect(page.getByTestId('scene-selection')).toHaveCount(0);
  await page.mouse.click(bounds!.x + bounds!.width * 0.2, bounds!.y + bounds!.height * 0.25);
  await expect(page.getByTestId('scene-selection')).toBeVisible();
  await host.press('Enter');
  await expect(page.getByLabel('文字内容')).toBeVisible();
  await page.getByLabel('文字内容').press('Escape');
  await expect(page.getByLabel('文字内容')).toBeHidden();
  await clickText();
  await expect(editor).toHaveValue('纵横家思想');
  const overlay = (await editor.boundingBox())!;
  expect((overlay.x - bounds!.x) / (bounds!.width / 800)).toBeCloseTo(136, 0);
  await editor.press('Escape');
  await expect(editor).toBeHidden();
  await expect.poll(pixels).toBe(initial);
  await expect(page.getByRole('button', { name: '保存' })).toBeDisabled();
  await clickText();
  await expect(editor).toBeVisible();
  await page.mouse.click(bounds!.x + bounds!.width * 0.95, bounds!.y + bounds!.height * 0.95);
  await expect(editor).toBeHidden();
  await expect(page.getByTestId('scene-selection')).toHaveCount(0);
  await clickText();
  const editedText = '纵横家思想体系及其在战国时期所面对的政治选择与历史影响';
  await editor.fill(editedText);
  await expect(page.locator('.work-editor-title [data-save-state="dirty"]')).toHaveText('未保存');
  await page.getByLabel('字号').fill('30');
  await page.getByRole('button', { name: '加粗' }).click();
  await page.getByRole('button', { name: '居中对齐' }).click();
  await page.getByRole('button', { name: '保存' }).click();
  await expect(page.getByText('已保存 · v2')).toBeVisible();
  await expect(page.locator('.work-editor-title [data-save-state="saved"]')).toHaveText('已保存 · v2');
  expect(savedScene.textInventory[0].sourceText).toBe(editedText);
  expect(savedEditor.text.text.align).toBe('center');
  expect(savedScene.nodes.find((node) => node.id === 'text')?.text.paragraphs[0].runs[0].style.fontWeight).toBe('700');
  expect(savedScene.nodes.find((node) => node.id === 'text')?.text.paragraphs[0].runs[0].style.fontSize).toBe(25);
  const lines = savedScene.nodes.find(node => node.id === 'text')!.text!.lines;
  expect(lines.length).toBeGreaterThan(1);
  expect(lines.flatMap(line => line.fragments.map(fragment => fragment.displayText)).join('')).toBe(editedText);
  expect(lines[0].baseline).toBe(132);
  for (const line of lines) {
    expect(line.fragments[0].frame.x).toBe(line.frame.x);
    expect(line.frame.x + line.frame.width / 2).toBeCloseTo(308, 0);
  }

  await editor.press('Escape');
  await expect(editor).toBeHidden();
  for (const [button, alignment] of [['右对齐', 'right'], ['左对齐', 'left']] as const) {
    await page.getByRole('button', { name: button }).click();
    await page.getByRole('button', { name: '保存' }).click();
    await expect(page.getByText(`已保存 · v${alignment === 'right' ? 3 : 4}`)).toBeVisible();
    const aligned = savedScene.nodes.find(node => node.id === 'text')!.text!.lines;
    expect(aligned[0].fragments[0].frame.x).toBe(aligned[0].frame.x);
    expect(alignment === 'right' ? aligned[0].frame.x + aligned[0].frame.width : aligned[0].frame.x)
      .toBeCloseTo(alignment === 'right' ? 480 : 136, 0);
  }
  const beforeDrag = savedEditor.text.text;
  const movedBounds = await host.boundingBox();
  await page.mouse.move(movedBounds!.x + movedBounds!.width * 0.2, movedBounds!.y + movedBounds!.height * 0.27);
  await page.mouse.down();
  await page.mouse.move(movedBounds!.x + movedBounds!.width * 0.25, movedBounds!.y + movedBounds!.height * 0.32);
  await page.mouse.up();
  await page.getByRole('button', { name: '保存' }).click();
  await expect(page.getByText('已保存 · v5')).toBeVisible();
  expect(savedEditor.text.text.box.x - beforeDrag.box.x).toBeCloseTo(40, 0);
  expect(savedEditor.text.text.baseline - beforeDrag.baseline).toBeCloseTo(22.5, 0);
  const rendered = await page.locator('.work-canvas-host canvas').evaluate((canvas) => {
    const context = (canvas as HTMLCanvasElement).getContext('2d');
    return context?.getImageData(1, 1, 1, 1).data[3];
  });
  expect(rendered).toBe(255);

  await page.getByLabel('作品名称').fill('纵横家思想修订');
  await page.clock.fastForward(60_000);
  await expect(page.getByText('已保存 · v6')).toBeVisible();
  expect(savedNames).toEqual(['纵横家思想修订']);

  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出并下载 PPTX' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('纵横家思想.pptx');
  await expect(page.getByRole('link', { name: '下载 PPTX' })).toHaveCount(0);
  expect(exportRevisions).toEqual([6]);
  const secondDownloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出并下载 PPTX' }).click();
  expect((await secondDownloadPromise).suggestedFilename()).toBe('纵横家思想.pptx');
  expect(exportRevisions).toEqual([6, 6]);

  await page.mouse.click(movedBounds!.x + movedBounds!.width * 0.75, movedBounds!.y + movedBounds!.height * 0.75);
  const savedPixels = await pixels();
  await page.reload();
  await expect(page.getByLabel('作品名称')).toHaveValue('纵横家思想修订');
  await expect(page.getByText('已保存 · v6')).toBeVisible();
  await expect.poll(pixels).toBe(savedPixels);

  await page.goto('/works');
  await page.getByRole('button', { name: /纵横家思想修订/ }).click();
  await expect(page).toHaveURL(/\/edit\/work-preview$/);
  await expect(page.locator('.work-canvas-host canvas')).toBeVisible();
});

test('keeps the editor mounted while loading an asset page', async ({ page }) => {
  const asset = imageScene();
  const pageOne = editableScene();
  const work = {
    id: 'asset-work',
    name: '资源页面测试',
    type: 'presentation',
    revision: 1,
    page_count: 2,
    pages: [
      { id: 'asset-page-1', position: 1, title: '普通页面' },
      { id: 'asset-page-2', position: 2, title: '图片页面' },
    ],
    latest_export: null,
  };
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'GET' && path === '/api/v1/works/asset-work')
      return route.fulfill({ json: work });
    if (request.method() === 'GET' && path === '/api/v1/works/asset-work/pages/asset-page-1')
      return route.fulfill({ json: { ...work.pages[0], scene_hash: 'a'.repeat(64), scene: pageOne, editor: { version: 1, text: {} } } });
    if (request.method() === 'GET' && path === '/api/v1/works/asset-work/pages/asset-page-2')
      return route.fulfill({ json: { ...work.pages[1], scene_hash: 'b'.repeat(64), scene: asset.scene, editor: { version: 1, text: {} } } });
    if (request.method() === 'GET' && path === '/api/v1/works/asset-work/pages/asset-page-2/assets/asset-pixel')
      return route.fulfill({ body: asset.bytes, contentType: 'image/png' });
    throw new Error(`Unexpected request: ${request.method()} ${path}`);
  });

  await page.goto('/edit/asset-work');
  await expect(page.locator('.work-canvas-host canvas')).toBeVisible();
  await page.locator('.work-pages button').nth(1).click();
  await expect(page.getByText('第 2 页 · 图片页面')).toBeVisible();
  await expect(page.locator('.work-canvas-host canvas')).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test('opens imported text with template whitespace as visible editable text', async ({ page }) => {
  const fixture = whitespaceScene();
  const work = {
    id: 'whitespace-work',
    name: '模板空白测试',
    type: 'presentation',
    revision: 1,
    page_count: 1,
    pages: [{ id: 'whitespace-page-1', position: 1, title: '模板空白' }],
    latest_export: null,
  };
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'GET' && path === '/api/v1/works/whitespace-work')
      return route.fulfill({ json: work });
    if (request.method() === 'GET' && path === '/api/v1/works/whitespace-work/pages/whitespace-page-1')
      return route.fulfill({ json: { ...work.pages[0], scene_hash: 'w'.repeat(64), scene: fixture.scene, editor: { version: 1, text: {} } } });
    throw new Error(`Unexpected request: ${request.method()} ${path}`);
  });

  await page.goto('/edit/whitespace-work');
  await expect(page.locator('.work-canvas-host canvas')).toBeVisible();
  const host = page.locator('.work-canvas-host');
  const bounds = await host.boundingBox();
  expect(bounds).not.toBeNull();
  const point = {
    x: bounds!.x + 160 * bounds!.width / 800,
    y: bounds!.y + 112 * bounds!.height / 450,
  };
  await page.mouse.click(point.x, point.y);
  await page.waitForTimeout(50);
  await page.mouse.click(point.x, point.y);

  const editor = page.getByLabel('文字内容');
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue(fixture.visibleText);
  const metrics = await editor.evaluate((input) => ({
    clientHeight: input.clientHeight,
    scrollHeight: input.scrollHeight,
  }));
  expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.clientHeight + 1);
});

test('edits a shared-owner text cluster after dragging all members', async ({ page }) => {
  const fixture = siblingConstrainedTextScene();
  const work = {
    id: 'sibling-work',
    name: '同行文本约束测试',
    type: 'presentation',
    revision: 1,
    page_count: 1,
    pages: [{ id: 'sibling-page-1', position: 1, title: '同行文本约束' }],
    latest_export: null,
  };
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'GET' && path === '/api/v1/works/sibling-work')
      return route.fulfill({ json: work });
    if (request.method() === 'GET' && path === '/api/v1/works/sibling-work/pages/sibling-page-1')
      return route.fulfill({ json: { ...work.pages[0], scene_hash: 's'.repeat(64), scene: fixture.scene, editor: { version: 1, text: {} } } });
    throw new Error(`Unexpected request: ${request.method()} ${path}`);
  });

  await page.goto('/edit/sibling-work');
  const host = page.locator('.work-canvas-host');
  await expect(host.locator('canvas')).toBeVisible();
  await expect.poll(() => host.locator('canvas').evaluate((element) =>
    (element as HTMLCanvasElement).getContext('2d')!.getImageData(130, 110, 1, 1).data[3],
  )).toBe(255);
  const bounds = await host.boundingBox();
  expect(bounds).not.toBeNull();
  const point = {
    x: bounds!.x + 550 * bounds!.width / 800,
    y: bounds!.y + 194 * bounds!.height / 450,
  };
  const labelPoint = {
    x: bounds!.x + 450 * bounds!.width / 800,
    y: bounds!.y + 174 * bounds!.height / 450,
  };
  const backgroundPoint = {
    x: bounds!.x + 200 * bounds!.width / 800,
    y: bounds!.y + 330 * bounds!.height / 450,
  };
  const selection = page.getByTestId('scene-selection');
  await page.mouse.click(labelPoint.x, labelPoint.y);
  const labelSelection = await selection.boundingBox();
  expect(labelSelection).not.toBeNull();
  await page.mouse.click(backgroundPoint.x, backgroundPoint.y);
  await page.mouse.click(point.x, point.y);
  const bodySelection = await selection.boundingBox();
  expect(bodySelection).toEqual(labelSelection);
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.move(point.x + 20, point.y + 10);
  await page.mouse.up();
  const movedSelection = await selection.boundingBox();
  expect(movedSelection).not.toBeNull();
  expect(movedSelection!.x).toBeCloseTo(bodySelection!.x + 20, 0);
  expect(movedSelection!.y).toBeCloseTo(bodySelection!.y + 10, 0);
  await page.waitForTimeout(50);
  await page.mouse.click(point.x + 20, point.y + 10);

  const editor = page.getByLabel('文字内容');
  await expect(editor).toBeFocused();
  await expect.poll(() => editor.evaluate((element) => (element as HTMLElement).innerText))
    .toBe(`权力导向｜\n${fixture.bodyText}`);
  await expect(editor.locator('span')).toHaveCount(3);
  const metrics = await editor.evaluate((input: HTMLElement) => ({
    clientHeight: input.clientHeight,
    scrollHeight: input.scrollHeight,
    lineHeight: Number.parseFloat(getComputedStyle(input).lineHeight),
  }));
  expect(metrics.scrollHeight).toBeGreaterThan(metrics.lineHeight * 1.5);
  expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.clientHeight + 1);
});

test('edits a shared-owner text cluster in one styled field and saves v2 topology', async ({ page }) => {
  const fixture = siblingConstrainedTextScene();
  const work = {
    id: 'cluster-work',
    name: '共享文本组测试',
    type: 'presentation',
    revision: 1,
    page_count: 1,
    pages: [{ id: 'cluster-page-1', position: 1, title: '共享文本组' }],
    latest_export: null,
  };
  let savedScene = fixture.scene;
  let savedEditor: any = { version: 1, text: {} };
  let revision = 1;
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'GET' && path === '/api/v1/works/cluster-work')
      return route.fulfill({ json: { ...work, revision } });
    if (request.method() === 'GET' && path === '/api/v1/works/cluster-work/pages/cluster-page-1')
      return route.fulfill({ json: { ...work.pages[0], scene_hash: 'c'.repeat(64), scene: savedScene, editor: savedEditor } });
    if (request.method() === 'PUT' && path === '/api/v1/works/cluster-work/pages/cluster-page-1') {
      const body = request.postDataJSON() as { scene: typeof savedScene; editor: any };
      savedScene = body.scene;
      savedEditor = body.editor;
      revision += 1;
      return route.fulfill({ json: { work_revision: revision, page_id: 'cluster-page-1', scene_hash: 'd'.repeat(64), editor: savedEditor, saved_at: new Date().toISOString() } });
    }
    throw new Error(`Unexpected request: ${request.method()} ${path}`);
  });

  await page.goto('/edit/cluster-work');
  const host = page.locator('.work-canvas-host');
  await expect(host.locator('canvas')).toBeVisible();
  const bounds = await host.boundingBox();
  expect(bounds).not.toBeNull();
  const point = {
    x: bounds!.x + 450 * bounds!.width / 800,
    y: bounds!.y + 174 * bounds!.height / 450,
  };
  await page.mouse.click(point.x, point.y);
  await expect(page.getByTestId('scene-selection')).toBeVisible();
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.move(point.x + 30, point.y + 12);
  await page.mouse.up();
  await page.getByRole('button', { name: '保存' }).click();
  await expect(page.getByText('已保存 · v2')).toBeVisible();
  expect(savedEditor.version).toBe(2);
  expect(Object.values(savedEditor.clusters)).toHaveLength(1);

  await page.reload();
  await expect(host.locator('canvas')).toBeVisible();
  const movedPoint = { x: point.x + 30, y: point.y + 12 };
  await page.mouse.dblclick(movedPoint.x, movedPoint.y);
  const editor = page.getByRole('textbox', { name: '文字内容' });
  await expect(editor).toBeVisible();
  await expect.poll(() => editor.evaluate((element) => (element as HTMLElement).innerText))
    .toBe('权力导向｜\n服务既有权力目标时，未必能保护弱势者');
  await expect(editor.locator('span')).toHaveCount(3);

  await editor.fill('权力导向｜策略调整后的完整说明');
  await expect(editor).toContainText('权力导向｜策略调整后的完整说明');
  await page.getByRole('button', { name: '保存' }).click();
  await expect(page.getByText('已保存 · v3')).toBeVisible();
  expect(savedEditor.version).toBe(2);
  expect(Object.values(savedEditor.clusters)).toHaveLength(1);
  expect(Object.values(savedEditor.clusters)[0]).toMatchObject({
    memberNodeIds: ['label', 'divider', 'text'],
  });
  const memberTexts = ['label', 'divider', 'text'].map((nodeId) =>
    savedScene.nodes.find((node) => node.id === nodeId)!.kind === 'text'
      ? (savedScene.nodes.find((node) => node.id === nodeId) as any).text.sourceText
      : '',
  );
  expect(memberTexts.join('')).toBe('权力导向｜策略调整后的完整说明');
  expect(savedScene.textInventory.map((item) => item.sourceText).join(''))
    .toContain('权力导向｜策略调整后的完整说明');
});

test('keeps Canvas text visible and preserves visual line breaks in a shared text cluster', async ({ page }) => {
  const scene = multilineClusterScene();
  const work = {
    id: 'multiline-work',
    name: '多行文本编辑测试',
    type: 'presentation',
    revision: 1,
    page_count: 1,
    pages: [{ id: 'multiline-page', position: 1, title: '多行文本' }],
    latest_export: null,
  };
  let savedScene = scene;
  let savedEditor: any = { version: 1, text: {} };
  let revision = 1;
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'GET' && path === '/api/v1/works/multiline-work')
      return route.fulfill({ json: { ...work, revision } });
    if (request.method() === 'GET' && path === '/api/v1/works/multiline-work/pages/multiline-page')
      return route.fulfill({ json: { ...work.pages[0], scene_hash: 'e'.repeat(64), scene: savedScene, editor: savedEditor } });
    if (request.method() === 'PUT' && path === '/api/v1/works/multiline-work/pages/multiline-page') {
      const body = request.postDataJSON() as { scene: SceneIR; editor: any };
      savedScene = body.scene;
      savedEditor = body.editor;
      revision += 1;
      return route.fulfill({ json: { work_revision: revision, page_id: 'multiline-page', scene_hash: 'f'.repeat(64), editor: savedEditor, saved_at: new Date().toISOString() } });
    }
    throw new Error(`Unexpected request: ${request.method()} ${path}`);
  });

  await page.goto('/edit/multiline-work');
  const host = page.locator('.work-canvas-host');
  const canvas = host.locator('canvas');
  await expect(canvas).toBeVisible();
  await expect.poll(() => canvas.evaluate((element) =>
    (element as HTMLCanvasElement).getContext('2d')!.getImageData(602, 210, 1, 1).data[3],
  )).toBe(255);
  const initialPixels = createHash('sha256').update(await canvas.evaluate((element) =>
    (element as HTMLCanvasElement).toDataURL(),
  )).digest('hex');
  const bounds = await host.boundingBox();
  expect(bounds).not.toBeNull();
  const point = {
    x: bounds!.x + 620 * bounds!.width / 800,
    y: bounds!.y + 216 * bounds!.height / 450,
  };
  await page.mouse.dblclick(point.x, point.y);

  const editor = page.getByRole('textbox', { name: '文字内容' });
  await expect(editor).toBeFocused();
  await expect.poll(() => editor.evaluate((element) => (element as HTMLElement).innerText))
    .toBe('是：完成\n否：修订计划');
  const overlayColor = await editor.evaluate((element) => getComputedStyle(element).color);
  expect(overlayColor).toBe('rgba(0, 0, 0, 0)');
  const editPixels = createHash('sha256').update(await canvas.evaluate((element) =>
    (element as HTMLCanvasElement).toDataURL(),
  )).digest('hex');
  expect(editPixels).toBe(initialPixels);

  await editor.fill('是：已完成\n否：修订计划');
  await expect.poll(() => editor.evaluate((element) => (element as HTMLElement).innerText))
    .toBe('是：已完成\n否：修订计划');
  await page.getByRole('button', { name: '保存' }).click();
  await expect(page.getByText('已保存 · v2')).toBeVisible();
  const savedCluster = Object.values(savedEditor.clusters)[0] as { lineBreakBeforeNodeIds: string[] };
  expect(savedCluster.lineBreakBeforeNodeIds).toContain('no');

  await page.reload();
  await expect(canvas).toBeVisible();
  const reopenedBounds = await host.boundingBox();
  expect(reopenedBounds).not.toBeNull();
  await page.mouse.dblclick(
    reopenedBounds!.x + 620 * reopenedBounds!.width / 800,
    reopenedBounds!.y + 216 * reopenedBounds!.height / 450,
  );
  const reopenedEditor = page.getByRole('textbox', { name: '文字内容' });
  await expect.poll(() => reopenedEditor.evaluate((element) => (element as HTMLElement).innerText))
    .toBe('是：已完成\n否：修订计划');
});

test('snaps dragged selections to nearby objects and lets Alt bypass snapping', async ({ page }) => {
  const scene = editableScene();
  const target = {
    id: 'snap-target',
    sourcePath: 'main/snap-target',
    kind: 'shape' as const,
    frame: { x: 520, y: 100, width: 100, height: 100 },
    fill: '#dce7f4',
    radii: [0, 0, 0, 0],
    borders: [0, 1, 2, 3].map(() => ({ width: 0, color: '#000000', style: 'none' })),
    shadows: [],
  };
  scene.nodes.push(target);
  scene.paintOps.splice(scene.paintOps.length - 1, 0, { op: 'draw', nodeId: target.id });

  const work = {
    id: 'snap-work',
    name: '吸附测试',
    type: 'presentation',
    revision: 1,
    page_count: 1,
    pages: [{ id: 'snap-page-1', position: 1, title: '吸附' }],
    latest_export: null,
  };
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'GET' && path === '/api/v1/works/snap-work')
      return route.fulfill({ json: work });
    if (request.method() === 'GET' && path === '/api/v1/works/snap-work/pages/snap-page-1')
      return route.fulfill({ json: { ...work.pages[0], scene_hash: 's'.repeat(64), scene, editor: { version: 2, text: {}, clusters: {} } } });
    if (request.method() === 'PUT' && path === '/api/v1/works/snap-work/pages/snap-page-1')
      return route.fulfill({ json: { work_revision: 2, page_id: 'snap-page-1', scene_hash: 't'.repeat(64), editor: { version: 2, text: {}, clusters: {} }, saved_at: new Date().toISOString() } });
    throw new Error(`Unexpected request: ${request.method()} ${path}`);
  });

  await page.goto('/edit/snap-work');
  const host = page.locator('.work-canvas-host');
  await expect(host.locator('canvas')).toBeVisible();
  const bounds = await host.boundingBox();
  expect(bounds).not.toBeNull();
  const scale = bounds!.width / 800;
  const point = (x: number, y: number) => ({ x: bounds!.x + x * scale, y: bounds!.y + y * scale });
  const selection = page.getByTestId('scene-selection');
  const selectionPoint = point(150, 120);
  await page.mouse.click(selectionPoint.x, selectionPoint.y);
  const initial = await selection.boundingBox();
  expect(initial).not.toBeNull();
  const start = point(300, 160);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 37 * scale, start.y);
  const objectLine = page.locator('.scene-snap-line.vertical[data-snap-source="object"]');
  await expect(objectLine).toBeVisible();
  await page.keyboard.down('Alt');
  await expect(page.getByTestId('scene-snap-line')).toHaveCount(0);
  await page.keyboard.up('Alt');
  await expect(objectLine).toBeVisible();
  await page.mouse.move(start.x + 34.5 * scale, start.y);
  await expect(page.locator('.scene-snap-line.vertical')).toBeVisible();
  await expect.poll(async () => (await selection.boundingBox())!.x).toBeCloseTo(initial!.x + 40 * scale, 0);
  await page.mouse.move(start.x + 29 * scale, start.y);
  await expect(page.locator('.scene-snap-line.vertical')).toHaveCount(0);
  await expect.poll(async () => (await selection.boundingBox())!.x).toBeCloseTo(initial!.x + 29 * scale, 0);
  await page.mouse.move(start.x + 37 * scale, start.y);
  await expect(page.locator('.scene-snap-line.vertical')).toBeVisible();
  await page.mouse.up();
  const snapped = await selection.boundingBox();
  expect(snapped).not.toBeNull();
  expect(snapped!.x).toBeCloseTo(initial!.x + 40 * scale, 0);
  await expect(page.getByTestId('scene-snap-line')).toHaveCount(0);

  const secondStart = point(300 + 40, 160);
  await page.mouse.move(secondStart.x, secondStart.y);
  await page.mouse.down();
  await page.keyboard.down('Alt');
  await page.mouse.move(secondStart.x + 34 * scale, secondStart.y);
  await expect(page.getByTestId('scene-snap-line')).toHaveCount(0);
  await page.mouse.up();
  await page.keyboard.up('Alt');
  const unsnapped = await selection.boundingBox();
  expect(unsnapped).not.toBeNull();
  expect(unsnapped!.x).toBeCloseTo(snapped!.x + 34 * scale, 0);

  const centerStart = point(194 + 180, 160);
  await page.mouse.move(centerStart.x, centerStart.y);
  await page.mouse.down();
  await page.mouse.move(centerStart.x + 21 * scale, centerStart.y);
  await expect(page.locator('.scene-snap-line[data-snap-source="page"]').first()).toBeVisible();
  await page.mouse.up();
  const pageCentered = await selection.boundingBox();
  expect(pageCentered).not.toBeNull();
  expect((pageCentered!.x - bounds!.x) / scale).toBeCloseTo(220, 0);
  await host.press('Control+z');
  expect((await selection.boundingBox())!.x).toBeCloseTo(unsnapped!.x, 1);
  await host.press('Control+y');
  expect((await selection.boundingBox())!.x).toBeCloseTo(pageCentered!.x, 1);

  const dragCanceled = point(350, 160);
  await page.mouse.move(dragCanceled.x, dragCanceled.y);
  await page.mouse.down();
  await page.mouse.move(dragCanceled.x - 40, dragCanceled.y + 20);
  await expect(host).toHaveAttribute('data-gesture', 'dragging');
  await page.keyboard.press('Control+z');
  await page.mouse.up();
  expect((await selection.boundingBox())!.x).toBeCloseTo(pageCentered!.x, 1);
});

test('positions objects at equal gaps, on a guide, and on a grid and reopens the saved page', async ({ page }) => {
  let scene = editableScene() as unknown as SceneIR;
  scene.nodes = scene.nodes.filter(({ id }) => id === 'root');
  scene.paintOps = [{ op: 'begin', nodeId: 'root' }];
  scene.textInventory = [];
  for (const [id, x, width] of [['before', 100, 50], ['moving', 230, 40], ['after', 400, 75]] as const) {
    scene.nodes.push({
      id, sourcePath: `main/${id}`, kind: 'shape', frame: { x, y: 100, width, height: 40 },
      fill: '#315574', radii: [0, 0, 0, 0],
      borders: Array.from({ length: 4 }, () => ({ width: 0, color: '#000000', style: 'none' })), shadows: [],
    });
    scene.paintOps.push({ op: 'draw', nodeId: id });
  }
  scene.paintOps.push({ op: 'end', nodeId: 'root' });

  let editor: WorkEditorState = { version: 2, text: {}, clusters: {} };
  let revision = 1;
  const descriptor = { id: 'snap-page', position: 1, title: '布局' };
  await page.route('**/api/v1/works/layout-snap**', async (route) => {
    const request = route.request();
    if (request.method() === 'PUT') {
      const body = request.postDataJSON() as { base_revision: number; scene: SceneIR; editor: WorkEditorState };
      expect(body.base_revision).toBe(revision);
      scene = body.scene;
      editor = body.editor;
      revision++;
      return route.fulfill({ json: {
        work_revision: revision, page_id: descriptor.id,
        scene_hash: 'e'.repeat(64), editor, saved_at: new Date().toISOString(),
      } });
    }
    if (new URL(request.url()).pathname.endsWith('/layout-snap')) {
      return route.fulfill({ json: {
        id: 'layout-snap', name: '拖动吸附', type: 'presentation', revision,
        page_count: 1, pages: [descriptor], latest_export: null,
      } });
    }
    return route.fulfill({ json: { ...descriptor, scene_hash: 'e'.repeat(64), scene, editor } });
  });

  await page.goto('/edit/layout-snap');
  const canvas = page.getByLabel('作品页面预览');
  await expect.poll(() => canvas.evaluate((element: HTMLCanvasElement) =>
    element.getContext('2d')!.getImageData(1, 1, 1, 1).data[3],
  )).toBe(255);
  const bounds = (await canvas.boundingBox())!;
  const scale = bounds.width / 800;
  const moveTo = (x: number, y: number) => page.mouse.move(bounds.x + x * scale, bounds.y + y * scale);
  const selection = page.getByTestId('scene-selection');
  const selectionX = async () => ((await selection.boundingBox())!.x - bounds.x) / scale;
  const settings = page.getByText('吸附与参考线', { exact: true });
  const snapLines = (source: string) => page.locator(`[data-snap-source="${source}"]`);
  const guide = page.getByTestId('scene-drawing-guide');

  await moveTo(248, 120);
  await page.mouse.down();
  await page.keyboard.down('Shift');
  await moveTo(270, 132);
  await expect(snapLines('spacing')).toHaveCount(2);
  await expect.poll(selectionX).toBeCloseTo(255, 1);
  await page.mouse.up();
  await page.keyboard.up('Shift');
  expect(((await selection.boundingBox())!.y - bounds.y) / scale).toBeCloseTo(100, 1);

  await settings.click();
  await page.getByLabel('智能吸附').uncheck();
  await page.getByRole('button', { name: '添加垂直参考线' }).click();
  await expect(guide).toHaveCount(1);
  await moveTo(400, 60);
  await page.mouse.down();
  await moveTo(560, 60);
  await page.mouse.up();
  await expect.poll(async () => ((await guide.boundingBox())!.x + 0.5 - bounds.x) / scale).toBeCloseTo(560, 1);

  await moveTo(275, 120);
  await page.mouse.down();
  await moveTo(537, 120);
  await expect(snapLines('guide')).toHaveCount(1);
  await expect.poll(selectionX).toBeCloseTo(520, 1);
  await page.mouse.up();

  await settings.click();
  await page.getByLabel('显示网格').check();
  await expect(page.locator('.scene-grid-overlay')).toBeVisible();
  await expect(page.getByLabel('吸附到网格')).not.toBeChecked();
  await page.getByLabel('吸附到网格').check();
  await page.getByLabel('显示网格').uncheck();
  await expect(page.locator('.scene-grid-overlay')).toHaveCount(0);

  await moveTo(535, 120);
  await page.mouse.down();
  await moveTo(598, 120);
  await expect(snapLines('grid').first()).toBeVisible();
  await expect.poll(selectionX).toBeCloseTo(580, 1);
  await page.mouse.up();
  expect(await selectionX()).toBeCloseTo(580, 1);
  await expect(page.getByTestId('scene-snap-line')).toHaveCount(0);

  const save = page.getByRole('button', { name: '保存', exact: true });
  await save.click();
  await expect(save).toBeDisabled();
  expect(scene.nodes.find(({ id }) => id === 'moving')?.frame).toEqual({ x: 580, y: 100, width: 40, height: 40 });
  expect(editor.guides).toEqual([{ id: expect.any(String), axis: 'x', position: expect.closeTo(560, 1) }]);
  expect(editor.grid).toEqual({ visible: false, enabled: true, spacing: 20 });

  await page.reload();
  await expect(guide).toHaveCount(1);
  await settings.click();
  await expect(page.getByLabel('智能吸附')).not.toBeChecked();
  await expect(page.getByLabel('吸附到网格')).toBeChecked();
  await moveTo(560, 60);
  await page.mouse.down();
  await moveTo(820, 60);
  await page.mouse.up();
  await expect(guide).toHaveCount(0);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(guide).toHaveCount(1);
  await page.getByRole('button', { name: '重做', exact: true }).click();
  await expect(guide).toHaveCount(0);
});

test('keeps editor save and PPTX export errors separately visible', async ({ page }) => {
  const scene = editableScene();
  const descriptor = { id: 'feedback-page', position: 1, title: '状态反馈' };
  const work = {
    id: 'feedback-work',
    name: '反馈状态测试',
    type: 'presentation',
    revision: 1,
    page_count: 1,
    pages: [descriptor],
    latest_export: null,
  };
  await page.route('**/api/v1/works/feedback-work**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'GET' && path === '/api/v1/works/feedback-work')
      return route.fulfill({ json: work });
    if (request.method() === 'GET' && path === '/api/v1/works/feedback-work/pages/feedback-page')
      return route.fulfill({ json: {
        ...descriptor, scene_hash: 'a'.repeat(64), scene, editor: { version: 2, text: {}, clusters: {} },
      } });
    if (request.method() === 'PATCH' && path === '/api/v1/works/feedback-work')
      return route.fulfill({ status: 503, json: { detail: { message: '保存服务暂不可用' } } });
    throw new Error(`Unexpected request: ${request.method()} ${path}`);
  });

  await page.goto('/edit/feedback-work');
  const title = page.getByLabel('作品名称');
  await title.fill('保存失败后的名称');
  await title.press('Enter');
  await expect(page.locator('.work-editor-error')).toContainText('保存服务暂不可用');

  await page.getByRole('button', { name: '导出并下载 PPTX' }).click();
  await expect(page.locator('.work-editor-export-error')).toContainText('保存服务暂不可用');
  await expect(page.getByRole('alert')).toHaveCount(2);
});
