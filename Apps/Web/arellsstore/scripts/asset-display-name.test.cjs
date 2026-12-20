const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

function load(file, dependencies = {}) {
  const filename = join(__dirname, '../src', file);
  const { outputText } = ts.transpileModule(readFileSync(filename, 'utf8'), {
    fileName: filename,
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  });
  const exports = {};
  vm.runInNewContext(outputText, { exports, require: (id) => dependencies[id] ?? require(id) }, { filename });
  return exports;
}

const portfolioLib = load('lib/publicPortfolio.ts');
const { cleanIssuerName, assetDisplayName } = load('lib/assetDisplayName.ts', { './publicPortfolio': portfolioLib });

test('issuer names drop share-class and listing parentheticals without leaving stray punctuation', () => {
  assert.equal(cleanIssuerName('AppLovin Corp. (Class A)'), 'AppLovin');
  assert.equal(cleanIssuerName('Meta Platforms, Inc. (Class A)'), 'Meta Platforms');
  assert.equal(cleanIssuerName('Shopify Inc. (Class A)'), 'Shopify');
  assert.equal(cleanIssuerName('PDD Holdings Inc. (ADR)'), 'PDD');
  assert.equal(cleanIssuerName('CrowdStrike Holdings, Inc. (Class A)'), 'CrowdStrike');
  assert.equal(cleanIssuerName('Palantir Technologies Inc. (Class A)'), 'Palantir Technologies');
});

test('issuer names drop corporate suffixes including N.V. without leftover commas or periods', () => {
  assert.equal(cleanIssuerName('NXP Semiconductors N.V.'), 'NXP Semiconductors');
  assert.equal(cleanIssuerName('Monolithic Power Systems, Inc.'), 'Monolithic Power Systems');
  assert.equal(cleanIssuerName('Apple Inc.'), 'Apple');
  assert.equal(cleanIssuerName('Roper Technologies, Inc.'), 'Roper Technologies');
  assert.equal(cleanIssuerName('Texas Instruments Incorporated'), 'Texas Instruments');
  assert.equal(cleanIssuerName('Broadcom Inc.'), 'Broadcom');
  assert.equal(cleanIssuerName('Qualcomm Incorporated'), 'Qualcomm');
  assert.equal(cleanIssuerName('Analog Devices, Inc.'), 'Analog Devices');
  assert.equal(cleanIssuerName('Synopsys, Inc.'), 'Synopsys');
  assert.equal(cleanIssuerName('Fortinet, Inc.'), 'Fortinet');
  assert.equal(cleanIssuerName('Palo Alto Networks, Inc.'), 'Palo Alto Networks');
  assert.equal(cleanIssuerName('Advanced Micro Devices, Inc.'), 'Advanced Micro Devices');
});

test('all-caps StockFit issuer lines still become clean proper names', () => {
  assert.equal(cleanIssuerName('APPLOVIN CORP CLASS A COMMON STOCK'), 'Applovin');
  assert.equal(cleanIssuerName('Alphabet Inc. Class A'), 'Alphabet');
});

test('asset display names built from cleaned issuers carry no artifacts', () => {
  assert.equal(assetDisplayName('AAPL', 'Meta Platforms, Inc. (Class A)'), 'Meta Platforms');
  assert.equal(assetDisplayName('PDD', 'PDD Holdings Inc. (ADR)'), 'PDD');
  assert.doesNotMatch(assetDisplayName('CRWD', 'CrowdStrike Holdings, Inc. (Class A)'), /[(),.]/);
});
