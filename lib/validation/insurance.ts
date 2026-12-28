import { z } from "zod";

export const INSURANCE_COVERAGE_TYPES = ["Health", "Emergency", "Life"] as const;

export const coverageTypeSchema = z.enum(
  INSURANCE_COVERAGE_TYPES,
  "Please select a coverage type"
);

export type InsuranceCoverageType = z.infer<typeof coverageTypeSchema>;

export const createInsurancePolicySchema = z.object({
  policyName: z.string().min(4, "Name is too short"),
  coverageType: coverageTypeSchema,
  monthlyPremium: z.coerce.number().positive().gt(0),
  coverageAmount: z.coerce.number().positive().gt(0),
});

export type CreateInsurancePolicyInput = z.infer<typeof createInsurancePolicySchema>;
