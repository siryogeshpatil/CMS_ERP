-- PAY: arrears when a salary structure is revised from an earlier date.
--
-- When HR adds a structure whose date falls in a month already paid, the next draft payroll pays
-- the difference for each such month: the earnings that month would have had under the revised
-- structure (with the same payable days) less what was paid, and the matching difference in each
-- deduction worked out from earnings (such as provident fund). Income tax follows from the month's
-- higher gross as usual. Each payslip records which months' arrears it settled, so a finalised
-- payroll settles them once; a later revision of the same month pays only the further difference.
-- A revision downwards is not recovered here: the office handles a recovery by hand.

alter table pay.payslips add column arrears jsonb not null default '[]' check (jsonb_typeof(arrears) = 'array');
