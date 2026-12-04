import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
test('deployment storage cleanup protects recovery points, business files, thresholds and concurrent changes',()=>{
 const r=spawnSync('python3',['-B','tests/server_storage_test.py'],{encoding:'utf8'});
 assert.equal(r.status,0,r.stdout+r.stderr);
});
test('deployment checks storage before either upload and reports after failed or successful deployment',()=>{
 const s=readFileSync('.github/workflows/deploy.yml','utf8');
 assert.ok(s.indexOf('name: Check server space before upload')<s.indexOf('name: Upload source to server'));
 assert.ok(s.indexOf('name: Check server space before upload')<s.indexOf('name: Upload and verify prebuilt image'));
 assert.match(s,/--threshold 60 --reserve-bytes \$reserve_bytes --image-bytes \$image_bytes --backup-room/);
 assert.match(s,/if: \$\{\{ always\(\) && steps\.ssh\.outcome == 'success' \}\}/);
 assert.doesNotMatch(s,/xargs -r rm/);
});
