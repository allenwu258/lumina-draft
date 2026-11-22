import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { PNG } from "pngjs";
import JSZip from "jszip";
import { deriveTextClusters } from "@lumina/scene-core";
import { convert, hash } from "../dist/capture.js";
import { writePptx } from "../dist/export/writer.js";
import { planPptxPage } from "../dist/export/plan.js";
import { color } from "../dist/export/color.js";
import { resolveFont } from "../dist/export/fonts.js";
import { rasterRegions } from "../dist/export/raster.js";
import { fixture, css } from "./fixtures.mjs";

test("saved Scene exports native text, tables and assets without HTML", async () => {
  const temp = await mkdtemp(join(tmpdir(), "lumina-pptx-"));
  const browser = await chromium.launch({ headless: true });
  try {
    const html =
      '<!doctype html><html><body style="margin:0"><main id="ppt-page" style="position:relative;width:800px;height:450px;background:white;font-family:Microsoft YaHei,sans-serif"><h1 style="margin:0;position:absolute;left:40px;top:36px;font-size:32px">中文标题 English</h1><p style="position:absolute;left:40px;top:120px;width:140px;font-size:20px">第一行正文第二行文字持续换行测试</p><p style="position:absolute;left:40px;top:220px;font-size:16px">独立段落</p><div style="position:absolute;left:40px;top:270px;width:200px;height:80px;background:#dbeafe;border:2px solid #2563eb;border-radius:12px"></div></main></body></html>';
    const scene = await convert(
      { html, htmlHash: hash(html), cssHash: hash("") },
      { browser, outputDir: join(temp, "capture") },
    );
    const output = join(temp, "out");
    await mkdir(output);
    const edited = structuredClone(scene);
    const paragraph = scene.nodes.find(
      (node) => node.kind === "text" && node.text.sourceText.includes("第一行正文"),
    );
    const editedParagraph = edited.nodes.find((node) => node.id === paragraph.id);
    const contentBox = { x: 53, y: 120, width: 140, height: 90 };
    for (const line of editedParagraph.text.lines) {
      const shift = contentBox.x + contentBox.width - line.frame.width - line.frame.x;
      line.frame.x += shift;
      for (const fragment of line.fragments) fragment.frame.x += shift;
    }
    const report = await writePptx(
      {
        title: "中文测试",
        inputHash: "a".repeat(64),
        pages: [
          { scene, sceneId: "native", assets: {} },
          {
            scene: edited, sceneId: "edited", assets: {},
            editor: { text: { [paragraph.id]: {
              align: "right", box: contentBox,
              baseline: editedParagraph.text.lines[0].baseline, lineHeight: 24,
            } } },
          },
        ],
      },
      output,
      resolve,
      browser,
    );
    assert.equal(report.pages[0].rasterRegions, 0);
    assert.equal(report.pages[0].fontMapVersion, "font-map-win32-v2");
    assert.ok(report.pages[0].nativeTextCharacterCount > 0);
    const textBoxes = report.pages[0].nativeTextBoxes.filter(
      (box) => box.nodeId === paragraph.id,
    );
    assert.equal(textBoxes.length, 1);
    assert.equal(textBoxes[0].paragraphCount, 1);
    assert.equal(
      textBoxes[0].softBreakCount,
      paragraph.text.lines.length - 1,
    );
    const pptx = await JSZip.loadAsync(
      await readFile(join(output, "presentation.pptx")),
    );
    const slideXml = await pptx.file("ppt/slides/slide1.xml").async("string");
    const editedXml = await pptx.file("ppt/slides/slide2.xml").async("string");
    const editedShapes = [...editedXml.matchAll(/<p:sp\b[\s\S]*?<\/p:sp>/g)]
      .map((match) => match[0])
      .filter((shape) => shape.includes(`name="text:${paragraph.id}"`));
    assert.equal(editedShapes.length, 1);
    assert.match(editedShapes[0], /<a:pPr[^>]*algn="r"/);
    assert.match(editedShapes[0], /<a:off x="807720"/);
    assert.match(editedShapes[0], /<a:ext cx="2133600"/);
    assert.equal((editedShapes[0].match(/<a:br\b/g) || []).length, paragraph.text.lines.length - 1);
    const textShape = [...slideXml.matchAll(/<p:sp\b[\s\S]*?<\/p:sp>/g)]
      .map((match) => match[0])
      .find((shape) => shape.includes(`name="text:${paragraph.id}"`));
    assert.ok(textShape);
    assert.equal((textShape.match(/<a:p(?=[\s>])/g) || []).length, 1);
    assert.equal(
      (textShape.match(/<a:br\b/g) || []).length,
      paragraph.text.lines.length - 1,
    );
    assert.equal(
      [...textShape.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)]
        .map((match) => match[1])
        .join(""),
      paragraph.text.lines
        .flatMap((line) => line.fragments.map((fragment) => fragment.displayText))
        .join(""),
    );
    const independentParagraph = scene.nodes.find(
      (node) =>
        node.kind === "text" && node.text.sourceText === "独立段落",
    );
    const independentShape = [...slideXml.matchAll(/<p:sp\b[\s\S]*?<\/p:sp>/g)]
      .map((match) => match[0])
      .find((shape) => shape.includes(`name="text:${independentParagraph.id}"`));
    assert.ok(independentShape);
    assert.notEqual(independentShape, textShape);
    assert.ok(report.pages[0].fontFaces.length > 0);
    assert.match(report.pages[0].fontFaces[0].postscriptName, /.+/);
    assert.match(report.pages[0].fontFaces[0].fontFileSha256, /^[a-f0-9]{64}$/);
    assert.ok(Number.isFinite(report.pages[0].nativeFragments[0].baseline));
    assert.ok(
      report.pages[0].nativeTexts.join("").includes("中文标题 English"),
    );
    assert.ok(report.pages[0].nativeTexts.join("").includes("第二行文字"));
    const style = scene.nodes.find((n) => n.kind === "text").text.paragraphs[0]
      .runs[0].style;
    assert.ok(
      resolveFont(style, "↶").family,
      "system glyph fallback must resolve a symbol absent from the requested face",
    );
    const fallbackPlan = planPptxPage(scene, () => {
      throw new Error("FONT_UNAVAILABLE: mixed glyph fallback");
    });
    assert.ok(
      fallbackPlan.elements.some(
        (e) => e.kind === "raster" && e.region.reason === "字体度量差异",
      ),
    );
    assert.ok(
      (await readFile(join(output, "presentation.pptx"))).length > 5000,
    );
    const large = join(temp, "twenty");
    await mkdir(large);
    const twenty = await writePptx(
      {
        title: "20 pages",
        inputHash: "c".repeat(64),
        pages: Array.from({ length: 20 }, (_, i) => ({
          scene,
          sceneId: `page-${i + 1}`,
          assets: {},
        })),
      },
      large,
      resolve,
      browser,
    );
    assert.equal(twenty.pages.length, 20);
    assert.deepEqual(
      twenty.pages.map((p) => p.sceneId),
      Array.from({ length: 20 }, (_, i) => `page-${i + 1}`),
    );
    const acceptance = resolve("data/pptx-acceptance/native");
    await mkdir(acceptance, { recursive: true });
    await writeFile(
      join(acceptance, "presentation.pptx"),
      await readFile(join(output, "presentation.pptx")),
    );
    await writeFile(join(acceptance, "scene.json"), JSON.stringify(scene));
  } finally {
    await browser.close();
    await rm(temp, { recursive: true, force: true });
  }
});

test("shared-owner text clusters export as one native text box with positioned member runs", async () => {
  const temp = await mkdtemp(join(tmpdir(), "lumina-pptx-text-cluster-"));
  const browser = await chromium.launch({ headless: true });
  try {
    const html = '<!doctype html><html><body style="margin:0"><main id="ppt-page" style="position:relative;width:800px;height:450px;background:white"><p style="position:absolute;left:40px;top:40px;font:20px Arial">seed</p></main></body></html>';
    const scene = await convert(
      { html, htmlHash: hash(html), cssHash: hash("") },
      { browser, outputDir: join(temp, "capture") },
    );
    const original = scene.nodes.find((node) => node.kind === "text");
    assert.ok(original);
    const style = original.text.paragraphs[0].runs[0].style;
    const firstText = "权力导向";
    const secondText = "正文连续编辑";
    const firstWidth = resolveFont(style, firstText).width;
    const secondWidth = resolveFont(style, secondText).width;
    const baseline = original.text.lines[0].baseline;
    const firstFrame = { ...original.frame, width: firstWidth };
    const secondFrame = { ...original.frame, x: firstFrame.x + firstWidth + 16, width: secondWidth };
    const makeMember = (id, sourcePath, text, frame) => {
      const member = structuredClone(original);
      member.id = id;
      member.sourcePath = sourcePath;
      member.frame = frame;
      const runId = `${id}_run`;
      member.text = {
        ownerId: original.text.ownerId,
        sourceText: text,
        paragraphs: [{ runs: [{ id: runId, sourceStart: 0, sourceEnd: text.length, style }] }],
        lines: [{
          frame,
          baseline,
          fragments: [{ runId, sourceStart: 0, sourceEnd: text.length, displayText: text, frame, baseline, measuredWidth: frame.width }],
        }],
      };
      return member;
    };
    const first = makeMember("cluster-first", `${original.sourcePath}/first`, firstText, firstFrame);
    const second = makeMember("cluster-second", `${original.sourcePath}/second`, secondText, secondFrame);
    const originalIndex = scene.nodes.findIndex((node) => node.id === original.id);
    scene.nodes.splice(originalIndex, 1, first, second);
    const drawIndex = scene.paintOps.findIndex((operation) => operation.op === "draw" && operation.nodeId === original.id);
    scene.paintOps.splice(drawIndex, 1, { op: "draw", nodeId: first.id }, { op: "draw", nodeId: second.id });
    scene.textInventory = [
      ...scene.textInventory.filter((item) => item.nodeId !== original.id),
      { sourcePath: first.sourcePath, sourceText: firstText, nodeId: first.id, reason: null, target: { kind: "text", nodeId: first.id } },
      { sourcePath: second.sourcePath, sourceText: secondText, nodeId: second.id, reason: null, target: { kind: "text", nodeId: second.id } },
    ];

    const [cluster] = deriveTextClusters(scene).filter((item) => item.memberNodeIds.length > 1);
    assert.ok(cluster);
    assert.deepEqual(cluster.memberNodeIds, [first.id, second.id]);
    assert.equal(cluster.members[1].gapBefore, 16);

    const output = join(temp, "out");
    await mkdir(output);
    const report = await writePptx({
      title: "Cluster export",
      inputHash: "e".repeat(64),
      pages: [{ scene, sceneId: "cluster", assets: {} }],
    }, output, resolve, browser);
    const boxes = report.pages[0].nativeTextBoxes.filter((box) => box.clusterId === cluster.id);
    assert.equal(boxes.length, 1);
    assert.deepEqual(boxes[0].memberNodeIds, cluster.memberNodeIds);
    assert.equal(boxes[0].text, `${firstText}\t${secondText}`);
    assert.deepEqual(report.pages[0].nativeTexts, [firstText, `\t${secondText}`]);

    const pptx = await JSZip.loadAsync(await readFile(join(output, "presentation.pptx")));
    const xml = await pptx.file("ppt/slides/slide1.xml").async("string");
    const clusterShapes = [...xml.matchAll(/<p:sp\b[\s\S]*?<\/p:sp>/g)]
      .map((match) => match[0])
      .filter((shape) => shape.includes(`name="text:${cluster.id}"`));
    assert.equal(clusterShapes.length, 1);
    assert.match(clusterShapes[0], /<a:tabLst><a:tab pos="[1-9][0-9]*"/);
    assert.match(clusterShapes[0], /<a:t>\t正文连续编辑<\/a:t>/);
  } finally {
    await browser.close();
    await rm(temp, { recursive: true, force: true });
  }
});

test("CSS gradient backgrounds export as image objects while text stays native", async () => {
  const temp = await mkdtemp(join(tmpdir(), "lumina-pptx-background-"));
  const browser = await chromium.launch({ headless: true });
  try {
    const html =
      '<!doctype html><html><body style="margin:0"><main id="ppt-page" style="position:relative;width:800px;height:450px;background:linear-gradient(90deg,#102030,#406080);font-family:Arial"><h1 style="margin:0;position:absolute;left:40px;top:36px;font-size:32px;color:white">Editable gradient title</h1></main></body></html>';
    const captureDir = join(temp, "capture");
    const scene = await convert(
      { html, htmlHash: hash(html), cssHash: hash("") },
      { browser, outputDir: captureDir },
    );
    const output = join(temp, "out");
    await mkdir(output);
    const report = await writePptx(
      {
        title: "Gradient background",
        inputHash: "b".repeat(64),
        pages: [
          {
            scene,
            sceneId: "gradient",
            assets: Object.fromEntries(
              scene.assets.map((asset) => [asset.id, join(captureDir, asset.file)]),
            ),
          },
        ],
      },
      output,
      resolve,
      browser,
    );
    const page = report.pages[0];
    assert.equal(page.rasterRegions, 0);
    assert.equal(page.nativeImageCount, 1);
    assert.equal(page.fullPageRasterCount, 0);
    assert.ok(page.nativeTexts.join("").includes("Editable gradient title"));
    assert.ok((await readFile(join(output, "presentation.pptx"))).length > 5000);
  } finally {
    await browser.close();
    await rm(temp, { recursive: true, force: true });
  }
});

test("composite Scene export preserves outside native text and transparent regions", async () => {
  const temp = await mkdtemp(join(tmpdir(), "lumina-pptx-composite-"));
  const browser = await chromium.launch({ headless: true });
  try {
    const scene = await convert(
      { html: fixture, htmlHash: hash(fixture), cssHash: hash(css) },
      { browser, outputDir: join(temp, "capture") },
    );
    const assets = Object.fromEntries(
      scene.assets.map((a) => [a.id, join(temp, "capture", a.file)]),
    );
    const output = join(temp, "out");
    await mkdir(output);
    const report = await writePptx(
      {
        title: "局部合成",
        inputHash: "b".repeat(64),
        pages: [
          { scene, sceneId: "composite", assets },
          { scene, sceneId: "second", assets },
        ],
      },
      output,
      resolve,
      browser,
    );
    assert.equal(report.pages.length, 2);
    assert.ok(report.pages[0].nativeTexts.join("").includes("HELLO SCENE IR"));
    assert.ok(report.pages[0].rasterRegions > 0);
    assert.equal(
      new Set(report.pages[0].coveredNodeIds).size,
      scene.paintOps.filter((o) => o.op === "draw").length,
    );
    const region = planPptxPage(scene).elements.find(
      (e) => e.kind === "raster",
    ).region;
    const bytes = Object.fromEntries(
      await Promise.all(
        scene.assets.map(async (a) => [
          a.id,
          (await readFile(assets[a.id])).toString("base64"),
        ]),
      ),
    );
    const [data] = await rasterRegions(browser, scene, bytes, [region]);
    const png = PNG.sync.read(Buffer.from(data.split(",")[1], "base64"));
    assert.ok(
      png.data.some((v, i) => i % 4 === 3 && v < 255),
      "region must retain transparency",
    );
    const acceptance = resolve("data/pptx-acceptance/composite");
    await mkdir(acceptance, { recursive: true });
    await writeFile(
      join(acceptance, "presentation.pptx"),
      await readFile(join(output, "presentation.pptx")),
    );
    await writeFile(join(acceptance, "scene.json"), JSON.stringify(scene));
  } finally {
    await browser.close();
    await rm(temp, { recursive: true, force: true });
  }
});

test("computed Tailwind colors convert to sRGB and alpha without silent black", () => {
  assert.deepEqual(color("rgba(37, 99, 235, 0.5)"), {
    color: "2563EB",
    transparency: 50,
  });
  assert.deepEqual(color("oklch(1 0 0)"), { color: "FFFFFF", transparency: 0 });
  assert.deepEqual(color("oklch(0 0 0 / 0.25)"), {
    color: "000000",
    transparency: 75,
  });
  assert.throws(() => color("unknown(1 2 3)"));
});
