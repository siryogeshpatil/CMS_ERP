/**
 * Data sources for accreditation metrics: figures worked out from the other modules for one
 * institution and academic year (and programme, where the framework records per programme).
 * A metric of any framework can be linked to a source; nothing here names a NAAC or NBA metric.
 *
 * The figures are worked out by qa.source_value in the database (migration 0049), which counts the
 * whole institution and returns a total or share with a line on how it was worked out.
 */
export interface Source {
  key: string;
  label: string;
  area: string;
  /** What the figure counts, shown beside the value. */
  description: string;
  valueType: 'number' | 'percent';
  /** Whether a programme narrows it (for frameworks that record per programme). */
  byProgramme: boolean;
}

export const SOURCES: Source[] = [
  {
    key: 'students.admitted', label: 'Students admitted', area: 'Students', valueType: 'number', byProgramme: true,
    description: 'Enrolments with an admission date in the year.',
  },
  {
    key: 'students.admitted_female_percent', label: 'Women among students admitted', area: 'Students', valueType: 'percent', byProgramme: true,
    description: 'Share of the year’s admissions whose recorded gender is female.',
  },
  {
    key: 'results.declared', label: 'Students with a published result', area: 'Examinations', valueType: 'number', byProgramme: true,
    description: 'Students with a published result for a period of the year (each student once per period).',
  },
  {
    key: 'results.pass_percent', label: 'Pass percentage', area: 'Examinations', valueType: 'percent', byProgramme: true,
    description: 'Published period results of the year that are a pass, out of all published (withheld results left out).',
  },
  {
    key: 'staff.teaching', label: 'Teaching staff', area: 'Staff', valueType: 'number', byProgramme: false,
    description: 'Teaching staff in post at any time in the year.',
  },
  {
    key: 'staff.teaching_doctorate_percent', label: 'Teaching staff with a doctorate', area: 'Staff', valueType: 'percent', byProgramme: false,
    description: 'Share of teaching staff in post in the year with a doctorate recorded.',
  },
  {
    key: 'research.journal_articles', label: 'Journal articles by staff', area: 'Research', valueType: 'number', byProgramme: false,
    description: 'Journal articles recorded by staff, by year of publication within the academic year’s calendar years.',
  },
  {
    key: 'development.staff_programmes', label: 'Staff development programmes attended', area: 'Staff', valueType: 'number', byProgramme: false,
    description: 'Faculty development, refresher, orientation and similar programmes that started in the year.',
  },
  {
    key: 'placements.students_placed', label: 'Students placed', area: 'Placements', valueType: 'number', byProgramme: true,
    description: 'Students with an accepted offer made in the year (each student once).',
  },
  {
    key: 'grievances.received', label: 'Grievances received', area: 'Grievances', valueType: 'number', byProgramme: false,
    description: 'Grievances lodged in the year.',
  },
  {
    key: 'grievances.resolved_percent', label: 'Grievances resolved', area: 'Grievances', valueType: 'percent', byProgramme: false,
    description: 'Share of the year’s grievances with a decision (resolved or turned down).',
  },
  {
    key: 'feedback.responses', label: 'Feedback responses', area: 'Feedback', valueType: 'number', byProgramme: false,
    description: 'Feedback forms submitted in the year.',
  },
  {
    key: 'library.titles', label: 'Library titles', area: 'Library', valueType: 'number', byProgramme: false,
    description: 'Titles in the library catalogue (books, journals and other material) at the end of the year.',
  },
  {
    key: 'admissions.applications', label: 'Admission applications', area: 'Admissions', valueType: 'number', byProgramme: true,
    description: 'Applications to admission cycles that opened in the year.',
  },
];

