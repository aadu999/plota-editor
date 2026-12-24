import test from 'node:test';
import assert from 'node:assert/strict';
import { specToImportedDiagram } from '../src/io/importVision.ts';

test('specToImportedDiagram creates cloudTile nodes with genuine vendor marks', () => {
  const spec = {
    title: 'Test Architecture',
    width: 1600,
    height: 1000,
    containers: [
      { id: 'group_vpc', text: 'AWS Cloud', box: [100, 50, 800, 600] },
      { id: 'group_az', text: 'Availability Zone', parent: 'group_vpc', box: [120, 100, 350, 400] },
    ],
    nodes: [
      { id: 'node_r53', text: 'Amazon Route 53', icon: 'aws-route53', box: [200, 150, 148, 164], parent: 'group_vpc' },
      { id: 'node_waf', text: 'AWS WAF', icon: 'aws-waf', box: [400, 150, 148, 164], parent: 'group_vpc' },
      { id: 'node_aurora', text: 'Amazon Aurora', box: [200, 350, 148, 164], parent: 'group_az' },
      { id: 'node_generic', text: 'Custom Worker', box: [600, 350, 140, 80] },
    ],
    edges: [
      { from: 'node_r53', to: 'node_waf', label: 'Filter' },
    ],
  };

  const diagram = specToImportedDiagram(spec);

  // Check containers
  const vpc = diagram.nodes['group_vpc'];
  assert.equal(vpc.kind, 'group');
  assert.equal(vpc.text, 'AWS Cloud');
  assert.equal(vpc.x, 100);
  // A vision import always carries a title banner (92px), so since 5c673c3
  // the whole drawing is moved down as one piece until its top clears it at
  // y = 108. The geometry is preserved: every shape moves by the same dy.
  const dy = vpc.y - 50;
  assert.equal(vpc.y, 108, 'the top frame clears the title banner');

  const az = diagram.nodes['group_az'];
  assert.equal(az.kind, 'group');
  assert.equal(az.parent, 'group_vpc');

  // Check cloudTile nodes
  const r53 = diagram.nodes['node_r53'];
  assert.equal(r53.kind, 'cloudTile');
  assert.equal(r53.styleKey, 'cloudTile');
  assert.ok(r53.image?.src.startsWith('data:image/svg+xml'));
  assert.equal(r53.x, 200);
  assert.equal(r53.y, 150 + dy, 'shapes keep their place relative to the frame');

  const waf = diagram.nodes['node_waf'];
  assert.equal(waf.kind, 'cloudTile');
  assert.ok(waf.image?.src.startsWith('data:image/svg+xml'));

  // Aurora should be resolved as cloudTile even without explicit icon key
  const aurora = diagram.nodes['node_aurora'];
  assert.equal(aurora.kind, 'cloudTile');
  assert.ok(aurora.image?.src.startsWith('data:image/svg+xml'));
  assert.equal(aurora.parent, 'group_az');

  // On a cloud diagram an unmatched service becomes a flagged '?' tile the
  // user can re-assign, never a silent plain card
  const generic = diagram.nodes['node_generic'];
  assert.equal(generic.kind, 'cloudTile');
  assert.equal(generic.meta?.missingIcon, true);
  assert.ok(diagram.warnings.some((w) => /Icons not matched/.test(w)));

  // Check edges
  const edge = Object.values(diagram.edges)[0];
  assert.equal(edge.from.node, 'node_r53');
  assert.equal(edge.to.node, 'node_waf');
  assert.equal(edge.label, 'Filter');
});

test('specToImportedDiagram normalizes OCR typos, drops container sub-labels, and avoids ? clutter', () => {
  const spec = {
    title: 'AWS Cloud Architecture',
    width: 1600,
    height: 1000,
    containers: [
      { id: 'grp_root', text: 'AWS Cloud', box: [0, -80, 1200, 800] },
      { id: 'grp_db', text: 'Group 1', parent: 'grp_root', box: [100, 300, 500, 300] },
    ],
    nodes: [
      { id: 'n_cw', text: 'Amazon ClouoWatch', box: [150, 120, 148, 164], parent: 'grp_root' },
      { id: 'n_apigw', text: 'Amazon AP Gateway', box: [350, 120, 148, 164], parent: 'grp_root' },
      { id: 'n_vpn', text: 'AWS Snc-1o-SteVPN', box: [550, 120, 148, 164], parent: 'grp_root' },
      { id: 'n_db_lbl', text: 'DATABASE', box: [200, 350, 148, 164], parent: 'grp_db' },
      { id: 'n_custom', text: 'Training', box: [400, 350, 136, 56], parent: 'grp_db' },
    ],
    edges: [
      { from: 'n_apigw', to: 'n_cw' },
    ],
  };

  const diagram = specToImportedDiagram(spec);

  // OCR typos normalized and resolved to authentic cloudTiles
  assert.equal(diagram.nodes['n_cw'].kind, 'cloudTile');
  assert.equal(diagram.nodes['n_cw'].text, 'Amazon CloudWatch');
  assert.equal(diagram.nodes['n_apigw'].kind, 'cloudTile');
  assert.equal(diagram.nodes['n_apigw'].text, 'Amazon API Gateway');
  assert.equal(diagram.nodes['n_vpn'].kind, 'cloudTile');
  assert.equal(diagram.nodes['n_vpn'].text, 'AWS Site-to-Site VPN');

  // Redundant container label dropped and upgraded generic parent title
  assert.equal(diagram.nodes['n_db_lbl'], undefined);
  assert.equal(diagram.nodes['grp_db'].text, 'DATABASE');

  // Unrecognized service item rendered as clickable '?' cloudTile
  assert.equal(diagram.nodes['n_custom'].kind, 'cloudTile');
  assert.equal(diagram.nodes['n_custom'].meta?.missingIcon, true);

  // Negative container y shifted safely below top banner
  assert.ok(diagram.nodes['grp_root'].y >= 104);
});
