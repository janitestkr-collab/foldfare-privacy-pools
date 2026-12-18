import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { evaluateSnapshotComparison } from '../src/domain/comparison.ts';
import { ENDPOINTS, FIXED_DEPOSIT_VECTOR } from '../src/domain/constants.ts';
import { formatDisplayUnits } from '../src/domain/decimal.ts';
import { verifyAllDepositArtifacts } from '../src/services/circuit-integrity.ts';
import { generateAndVerifySampleDepositProof } from '../src/services/deposit-proof.ts';
import { fetchLivePublicSnapshot } from '../src/services/public-data.ts';
import {
  checkDepositProofOnChain,
  deserializeChainProof,
} from '../src/services/verifier-rpc.ts';

async function main() {
  console.log('=== Foldfare Live Smoke (L01-L05) ===');

  // 1. Live BSC mainnet + ASP + Relayer dual-quantity fetch with block hash parity & dynamic depositVerifier()
  const { snapshot, warnings } = await fetchLivePublicSnapshot();
  assert.equal(snapshot.chainId, 56);
  assert.equal(snapshot.zapApproved, true, 'RelaySwaps approvedZaps(zap) must be true');
  assert.equal(snapshot.swapsSupported, true, 'Relayer swapsSupported must be true');
  assert.equal(snapshot.ppUsdtEnabled, true, 'ppUSDT must be enabled on Entrypoint');
  assert.equal(snapshot.usdtDirectEnabled, false, 'Direct USDT deposit should remain disabled');

  const sep4 = snapshot.observations[0]!;
  const cmp10 = evaluateSnapshotComparison({
    quote: snapshot.quotes[10],
    observation: sep4,
    mode: 'live',
    maxRelayFeeShares: snapshot.maxRelayFeeShares,
  });
  const cmp100 = evaluateSnapshotComparison({
    quote: snapshot.quotes[100],
    observation: sep4,
    mode: 'live',
    maxRelayFeeShares: snapshot.maxRelayFeeShares,
  });
  assert.equal(cmp10.ok, true);
  assert.equal(cmp100.ok, true);

  console.log(`Pinned block: ${snapshot.blockNumber.toString()} (${snapshot.blockTimestamp})`);
  console.log(`Block hash:   ${snapshot.blockHash}`);
  console.log(`Verifier:     ${snapshot.depositVerifier} (from PoolVault.depositVerifier())`);
  console.log(`ASP sync:     ${snapshot.aspRootsMatch} (root ${snapshot.aspRoot})`);
  if (cmp10.ok && cmp100.ok) {
    console.log(
      `10 ppUSDT:    ${cmp10.verdict} (${formatDisplayUnits(cmp10.deltaUsdt, 18, 4)} USDT; fee ${formatDisplayUnits(cmp10.relayFeeShares, 18, 4)} ppUSDT)`
    );
    console.log(
      `100 ppUSDT:   ${cmp100.verdict} (${formatDisplayUnits(cmp100.deltaUsdt, 18, 4)} USDT; fee ${formatDisplayUnits(cmp100.relayFeeShares, 18, 4)} ppUSDT)`
    );
  }
  if (warnings.length > 0) {
    console.log('Warnings:', warnings);
  }

  // 2. Real Groth16 deposit proof + live chain-56 verifier eth_call (original true, value+1 false)
  const repoRoot = process.cwd();
  const verifiedArtifacts = await verifyAllDepositArtifacts({
    wasm: new Uint8Array(readFileSync(join(repoRoot, 'public/circuits/deposit/deposit.wasm'))),
    zkey: new Uint8Array(readFileSync(join(repoRoot, 'public/circuits/deposit/groth16_pkey.zkey'))),
    vkey: new Uint8Array(readFileSync(join(repoRoot, 'public/circuits/deposit/groth16_vkey.json'))),
  });

  const proofOut = await generateAndVerifySampleDepositProof({
    verifiedArtifacts,
    shareAmount: 10,
    mode: 'fixed-vector',
    quoteUnderlyingNeeded: snapshot.quotes[10].quoteUnderlyingNeeded,
  });
  assert.equal(proofOut.localVerified, true);
  assert.equal(proofOut.tamperedLocalVerified, false);
  assert.equal(
    proofOut.unsignedYieldSummary,
    null,
    'Unsigned yield summary must stay hidden unless real wallet-free prepareYieldDeposit succeeds'
  );
  assert.equal(
    proofOut.commitment.toLowerCase(),
    FIXED_DEPOSIT_VECTOR.expectedCommitment.toLowerCase()
  );

  const onChain = await checkDepositProofOnChain({
    rpcUrl: ENDPOINTS.rpc,
    verifierAddress: snapshot.depositVerifier,
    proof: deserializeChainProof(proofOut.formattedProof),
  });
  assert.equal(onChain.validProofAccepted, true, 'Live verifier must accept valid proof');
  assert.equal(onChain.tamperedValueAccepted, false, 'Live verifier must reject value + 1');
  assert.match(onChain.blockTag, /^0x[0-9a-fA-F]+$/, 'On-chain verifier check must use a pinned hex block tag');

  console.log(
    `On-chain verifier (${onChain.verifierAddress} @ pinned block ${onChain.blockNumber.toString()} / ${onChain.blockTag}): original=${onChain.validProofAccepted}, value+1=${onChain.tamperedValueAccepted}`
  );

  // Clean up snarkjs BN254 thread manager so process exits cleanly without libuv error
  const curve = (globalThis as { curve_bn128?: { terminate?: () => Promise<void> } }).curve_bn128;
  if (curve?.terminate) {
    await curve.terminate();
  }
  console.log('LIVE SMOKE PASSED');
}

main().catch((err) => {
  console.error('LIVE SMOKE FAILED:', err);
  process.exit(1);
});
