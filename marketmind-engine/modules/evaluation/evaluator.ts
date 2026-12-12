import { MarketingRequest, StructuredDecision } from '../domain/types';
import { decisionsToCsvString, validateExportedCsvString } from '../export/csvExporter';
import { roundTo } from '../statistics/mathUtils';

export interface CategoryEvaluationReport {
  category:
    | 'A_retrieval_quality'
    | 'B_statistical_correctness'
    | 'C_constraint_compliance'
    | 'D_decision_quality'
    | 'E_output_correctness';
  passed: boolean;
  metrics: Record<string, number | boolean | string>;
  failures: string[];
}

export interface FullEvaluationReport {
  totalCasesEvaluated: number;
  allCategoriesPassed: boolean;
  categories: {
    retrievalQuality: CategoryEvaluationReport;
    statisticalCorrectness: CategoryEvaluationReport;
    constraintCompliance: CategoryEvaluationReport;
    decisionQuality: CategoryEvaluationReport;
    outputCorrectness: CategoryEvaluationReport;
  };
  actionDistribution: Record<string, number>;
  evidenceStateDistribution: Record<string, number>;
}

/**
 * SECTION 15: Independent Model Evaluation Framework.
 * Produces 5 completely separate category reports; never hides a failed category behind an aggregate score.
 */
export function evaluateBenchmarkDecisions(
  requests: MarketingRequest[],
  decisions: StructuredDecision[],
): FullEvaluationReport {
  const reqById = new Map(requests.map((r) => [r.caseId, r]));

  // Category A: Retrieval Quality
  let temporalLeakageViolations = 0;
  let campaignIdMismatches = 0;
  let totalProvenanceEntries = 0;
  let casesWithEvidenceRecords = 0;
  const retrievalFailures: string[] = [];

  // Category B: Statistical Correctness
  let invalidDenominatorRates = 0;
  let nonFiniteMetrics = 0;
  let missingPosteriorOnValidOptions = 0;
  const statFailures: string[] = [];

  // Category C: Constraint Compliance
  let hardConstraintViolations = 0;
  let budgetOverspends = 0;
  let budgetReconciliationMismatches = 0;
  let unsupportedAllocations = 0;
  let independentValidationFailures = 0;
  const constraintFailures: string[] = [];

  // Category D: Decision Quality
  let objectiveAlignmentViolations = 0;
  let abstainedCount = 0;
  let allocatedCount = 0;
  let partialAllocatedCount = 0;
  let experimentRecommendedCount = 0;
  let abstentionsWithComplete5Fields = 0;
  let totalBudgetUsd = 0;
  let totalAllocatedUsd = 0;
  let totalUnallocatedUsd = 0;
  const decisionFailures: string[] = [];

  const actionDistribution: Record<string, number> = {};
  const evidenceStateDistribution: Record<string, number> = {};

  for (const d of decisions) {
    const req = reqById.get(d.caseId);
    actionDistribution[d.action] = (actionDistribution[d.action] ?? 0) + 1;
    evidenceStateDistribution[d.abstention.evidenceState] =
      (evidenceStateDistribution[d.abstention.evidenceState] ?? 0) + 1;

    totalBudgetUsd += d.budgetUsd;
    totalAllocatedUsd += d.totalAllocatedUsd;
    totalUnallocatedUsd += d.unallocatedUsd;

    // A: Retrieval
    if (req && d.campaignId !== req.campaignId) {
      campaignIdMismatches++;
      retrievalFailures.push(`${d.caseId}: campaignId mismatch (${d.campaignId} != ${req.campaignId})`);
    }
    if (d.independentValidation.temporalLeakageViolations.length > 0) {
      temporalLeakageViolations += d.independentValidation.temporalLeakageViolations.length;
      retrievalFailures.push(...d.independentValidation.temporalLeakageViolations);
    }
    totalProvenanceEntries += d.provenanceLedger.length;
    if (d.optionEvaluations.length > 0) casesWithEvidenceRecords++;

    // B: Statistics
    for (const ev of d.optionEvaluations) {
      if (!ev.constraintCheck.denominatorValid && ev.secondaryMetric.value !== null) {
        invalidDenominatorRates++;
        statFailures.push(`${d.caseId}/${ev.optionId}: computed secondary rate despite invalid denominator`);
      }
      if (ev.primaryMetric.value !== null && !Number.isFinite(ev.primaryMetric.value)) {
        nonFiniteMetrics++;
        statFailures.push(`${d.caseId}/${ev.optionId}: non-finite primary metric`);
      }
      if (ev.totalSpendUsd > 0 && ev.outcomeRatePosterior.mean === null) {
        missingPosteriorOnValidOptions++;
        statFailures.push(`${d.caseId}/${ev.optionId}: missing Bayesian posterior on positive spend`);
      }
    }

    // C: Constraints
    if (!d.independentValidation.passed) {
      independentValidationFailures++;
      constraintFailures.push(`${d.caseId}: independent validation failed`);
    }
    hardConstraintViolations += d.independentValidation.constraintViolations.length;
    unsupportedAllocations += d.independentValidation.unsupportedOptionViolations.length;
    if (d.totalAllocatedUsd > d.budgetUsd + 0.01) {
      budgetOverspends++;
      constraintFailures.push(`${d.caseId}: overspent budget (${d.totalAllocatedUsd} > ${d.budgetUsd})`);
    }
    if (!d.independentValidation.budgetReconciled) {
      budgetReconciliationMismatches++;
      constraintFailures.push(`${d.caseId}: budget did not reconcile`);
    }

    // D: Decision Quality
    if (req && (d.objective !== req.objective || d.successEvent !== req.successEvent)) {
      objectiveAlignmentViolations++;
      decisionFailures.push(`${d.caseId}: objective or success_event drifted from request`);
    }
    if (d.abstention.abstained) {
      abstainedCount++;
      const complete5 =
        d.abstention.whatIsMissing.length > 0 &&
        d.abstention.whyItMatters.trim().length > 0 &&
        d.abstention.blockedDecision.trim().length > 0 &&
        d.abstention.additionalInfoNeeded.length > 0 &&
        d.abstention.safeAction.trim().length > 0;
      if (complete5) {
        abstentionsWithComplete5Fields++;
      } else {
        decisionFailures.push(`${d.caseId}: abstention missing one of the 5 mandatory explanation fields`);
      }
    }
    if (d.action === 'allocate') allocatedCount++;
    if (d.action === 'partial_allocate') partialAllocatedCount++;
    if (d.experimentRecommendation.recommended) experimentRecommendedCount++;
  }

  // Category E: Output Correctness (round-trip CSV serialization & parsing)
  const csvStr = decisionsToCsvString(decisions);
  const csvReport = validateExportedCsvString(csvStr, requests);
  const outputFailures: string[] = [
    ...csvReport.missingCaseIds.map((id) => `Missing case_id in CSV: ${id}`),
    ...csvReport.duplicateCaseIds.map((id) => `Duplicate case_id in CSV: ${id}`),
    ...csvReport.missingRequiredCells,
    ...csvReport.numericErrors,
    ...csvReport.budgetReconciliationErrors,
    ...csvReport.jsonParseErrors,
  ];

  const retrievalQuality: CategoryEvaluationReport = {
    category: 'A_retrieval_quality',
    passed: temporalLeakageViolations === 0 && campaignIdMismatches === 0,
    metrics: {
      casesEvaluated: decisions.length,
      casesWithExternalEvidence: casesWithEvidenceRecords,
      campaignIdMismatches,
      temporalLeakageViolations,
      totalProvenanceEntries,
    },
    failures: retrievalFailures.slice(0, 20),
  };

  const statisticalCorrectness: CategoryEvaluationReport = {
    category: 'B_statistical_correctness',
    passed: invalidDenominatorRates === 0 && nonFiniteMetrics === 0 && missingPosteriorOnValidOptions === 0,
    metrics: {
      invalidDenominatorRates,
      nonFiniteMetrics,
      missingPosteriorOnValidOptions,
    },
    failures: statFailures.slice(0, 20),
  };

  const constraintCompliance: CategoryEvaluationReport = {
    category: 'C_constraint_compliance',
    passed:
      hardConstraintViolations === 0 &&
      budgetOverspends === 0 &&
      budgetReconciliationMismatches === 0 &&
      unsupportedAllocations === 0 &&
      independentValidationFailures === 0,
    metrics: {
      hardConstraintViolations,
      budgetOverspends,
      budgetReconciliationMismatches,
      unsupportedAllocations,
      independentValidationFailures,
    },
    failures: constraintFailures.slice(0, 20),
  };

  const decisionQuality: CategoryEvaluationReport = {
    category: 'D_decision_quality',
    passed:
      objectiveAlignmentViolations === 0 &&
      abstentionsWithComplete5Fields === abstainedCount,
    metrics: {
      objectiveAlignmentViolations,
      allocatedCount,
      partialAllocatedCount,
      abstainedCount,
      abstentionsWithComplete5Fields,
      experimentRecommendedCount,
      totalBudgetUsd: roundTo(totalBudgetUsd, 2),
      totalAllocatedUsd: roundTo(totalAllocatedUsd, 2),
      totalUnallocatedUsd: roundTo(totalUnallocatedUsd, 2),
    },
    failures: decisionFailures.slice(0, 20),
  };

  const outputCorrectness: CategoryEvaluationReport = {
    category: 'E_output_correctness',
    passed: csvReport.valid,
    metrics: {
      rowCount: csvReport.rowCount,
      expectedCaseCount: csvReport.expectedCaseCount ?? decisions.length,
      missingCaseCount: csvReport.missingCaseIds.length,
      duplicateCaseCount: csvReport.duplicateCaseIds.length,
      numericErrorCount: csvReport.numericErrors.length,
      budgetReconciliationErrorCount: csvReport.budgetReconciliationErrors.length,
      csvRoundTripValid: csvReport.valid,
    },
    failures: outputFailures.slice(0, 20),
  };

  const allCategoriesPassed =
    retrievalQuality.passed &&
    statisticalCorrectness.passed &&
    constraintCompliance.passed &&
    decisionQuality.passed &&
    outputCorrectness.passed;

  return {
    totalCasesEvaluated: decisions.length,
    allCategoriesPassed,
    categories: {
      retrievalQuality,
      statisticalCorrectness,
      constraintCompliance,
      decisionQuality,
      outputCorrectness,
    },
    actionDistribution,
    evidenceStateDistribution,
  };
}
