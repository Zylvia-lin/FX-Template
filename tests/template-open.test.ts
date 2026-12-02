import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  compareHoudiniVersions,
  DEFAULT_LIBRARY_SHARE_ROOT,
  templateHoudiniFiles,
  templateShareDirectory,
  templateShareFilePath,
} from '../src/shared/template-open';
import { scanHoudiniDirectories } from '../src/frontend/desktop/houdini';

const sampleId = '11111111-2222-3333-4444-555555555555';
const sampleVersion = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

test('模板共享路径默认转换为 \\\\zx-nas\\FX_DATA\\Library 并校验参数', () => {
  assert.equal(DEFAULT_LIBRARY_SHARE_ROOT, '\\\\zx-nas\\FX_DATA\\Library');
  assert.equal(
    templateShareDirectory(sampleId, sampleVersion),
    `\\\\zx-nas\\FX_DATA\\Library\\templates\\${sampleId}\\${sampleVersion}\\project`,
  );
  assert.equal(
    templateShareFilePath(sampleId, sampleVersion, 'scene/fx_fire.hip'),
    `\\\\zx-nas\\FX_DATA\\Library\\templates\\${sampleId}\\${sampleVersion}\\project\\scene\\fx_fire.hip`,
  );
  assert.equal(
    templateShareDirectory(sampleId, sampleVersion, '\\\\nas-alt\\Share\\Library\\'),
    `\\\\nas-alt\\Share\\Library\\templates\\${sampleId}\\${sampleVersion}\\project`,
  );
  assert.throws(() => templateShareDirectory('not-a-uuid', sampleVersion));
  assert.throws(() => templateShareFilePath(sampleId, sampleVersion, '../escape.hip'));
  assert.throws(() => templateShareFilePath(sampleId, sampleVersion, 'a\\b.hip'));
});

test('筛选模板清单中的 Houdini 工程文件并忽略压缩包条目', () => {
  const files = templateHoudiniFiles([
    { path: 'main.hip', bytes: 10, sha256: 'a', kind: 'houdini' },
    { path: 'lookdev.hiplc', bytes: 10, sha256: 'b', kind: 'other' },
    { path: 'preview.mov', bytes: 10, sha256: 'c', kind: 'movie' },
    { path: 'backup.zip', bytes: 10, sha256: 'd', kind: 'houdini', entries: [{ path: 'old.hip', bytes: 1, sha256: 'e', kind: 'houdini' }] },
  ]);
  assert.deepEqual(files, ['main.hip', 'lookdev.hiplc']);
});

test('扫描本机 Houdini 安装目录并按版本号降序排列', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vfx-houdini-test-'));
  try {
    const sidefx = path.join(root, 'Side Effects Software');
    await mkdir(path.join(sidefx, 'Houdini 20.0.751', 'bin'), { recursive: true });
    await mkdir(path.join(sidefx, 'Houdini 21.0.792', 'bin'), { recursive: true });
    await mkdir(path.join(sidefx, 'Houdini 22.0.466', 'bin'), { recursive: true });
    await mkdir(path.join(sidefx, 'Launcher', 'bin'), { recursive: true });
    await writeFile(path.join(sidefx, 'Houdini 20.0.751', 'bin', 'houdinifx.exe'), '');
    await writeFile(path.join(sidefx, 'Houdini 21.0.792', 'bin', 'houdini.exe'), '');
    await writeFile(path.join(sidefx, 'Houdini 22.0.466', 'bin', 'houdini.exe'), '');

    const detected = await scanHoudiniDirectories([sidefx], [path.join(sidefx, 'Houdini 21.0.792')]);
    assert.deepEqual(
      detected.map(item => ({ version: item.version, label: item.label, exe: path.basename(item.executable) })),
      [
        { version: '22.0.466', label: 'Houdini 22.0.466', exe: 'houdini.exe' },
        { version: '21.0.792', label: 'Houdini 21.0.792', exe: 'houdini.exe' },
        { version: '20.0.751', label: 'Houdini 20.0.751', exe: 'houdinifx.exe' },
      ],
    );
    assert.ok(compareHoudiniVersions('22.0.466', '21.0.792') < 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
