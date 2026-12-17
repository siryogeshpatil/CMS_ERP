-- 0002 Reference data: Phase 1 permissions and the system roles from SRS section 8.
-- Later phases add their own permissions in their own migrations.

insert into iam.permissions (code, module, description, requires_mfa) values
  ('org.group.view',          'org',   'View educational groups', false),
  ('org.group.create',        'org',   'Create educational groups', true),
  ('org.group.update',        'org',   'Edit educational groups', false),
  ('org.institution.view',    'org',   'View institutions', false),
  ('org.institution.create',  'org',   'Create institutions', false),
  ('org.institution.update',  'org',   'Edit or deactivate institutions', false),
  ('org.campus.view',         'org',   'View campuses', false),
  ('org.campus.manage',       'org',   'Create, edit or deactivate campuses', false),
  ('org.department.view',     'org',   'View departments', false),
  ('org.department.manage',   'org',   'Create, edit or deactivate departments', false),
  ('org.authority.view',      'org',   'View universities, boards and awarding bodies', false),
  ('org.authority.manage',    'org',   'Create or edit universities, boards and awarding bodies', false),
  ('org.affiliation.view',    'org',   'View affiliations and their history', false),
  ('org.affiliation.manage',  'org',   'Create or edit affiliations', false),
  ('iam.user.view',           'iam',   'View user accounts', false),
  ('iam.user.manage',         'iam',   'Create, edit, disable or unlock user accounts', true),
  ('iam.role.view',           'iam',   'View roles and permissions', false),
  ('iam.role.manage',         'iam',   'Create or edit custom roles', true),
  ('iam.assignment.view',     'iam',   'View role assignments', false),
  ('iam.assignment.manage',   'iam',   'Grant or revoke role assignments', true),
  ('ops.audit.view',          'ops',   'View audit logs', false);

insert into iam.roles (code, name, description, is_system) values
  ('super_admin',           'Super Administrator',        'Platform setup and global masters', true),
  ('group_admin',           'Group Administrator',        'Administers one educational group', true),
  ('group_management',      'Group Management',           'Consolidated read-only oversight of a group', true),
  ('institution_admin',     'Institution Administrator',  'Administers one institution', true),
  ('principal',             'Principal',                  'Head of an institution', true),
  ('vice_principal',        'Vice Principal',             'Deputy head of an institution', true),
  ('iqac_coordinator',      'IQAC Coordinator',           'Academic quality and feedback', true),
  ('accreditation_coordinator', 'NAAC / NBA Coordinator', 'Accreditation evidence and reports', true),
  ('hod',                   'Head of Department',         'Department academics and marks review', true),
  ('faculty',               'Faculty',                    'Teaching, attendance and assessment', true),
  ('exam_controller',       'Examination Controller',     'Examinations, approvals and results', true),
  ('accounts_officer',      'Accounts Officer',           'Fees and finance', true),
  ('admission_officer',     'Admission Officer',          'Admissions', true),
  ('librarian',             'Librarian',                  'Library', true),
  ('hr_admin',              'HR Administrator',           'Staff records', true),
  ('placement_officer',     'Placement Officer',          'Placements and internships', true),
  ('student_support',       'Student Support Officer',    'Grievances and counselling', true),
  ('student',               'Student',                    'Own records only', true),
  ('alumni',                'Alumni',                     'Own alumni record only', true),
  ('auditor',               'Auditor',                    'Time-boxed read-only review', true);

-- Super Administrator: every permission.
insert into iam.role_permissions (role_id, permission_code)
select r.id, p.code from iam.roles r cross join iam.permissions p where r.code = 'super_admin';

-- Other roles: explicit lists.
with grants (role_code, perms) as (values
  ('group_admin', array['org.group.view','org.group.update','org.institution.view','org.institution.create',
     'org.institution.update','org.campus.view','org.campus.manage','org.department.view','org.department.manage',
     'org.authority.view','org.authority.manage','org.affiliation.view','org.affiliation.manage',
     'iam.user.view','iam.user.manage','iam.role.view','iam.role.manage','iam.assignment.view',
     'iam.assignment.manage','ops.audit.view']),
  ('group_management', array['org.group.view','org.institution.view','org.campus.view','org.department.view',
     'org.authority.view','org.affiliation.view']),
  ('institution_admin', array['org.group.view','org.institution.view','org.institution.update','org.campus.view',
     'org.campus.manage','org.department.view','org.department.manage','org.authority.view',
     'org.affiliation.view','org.affiliation.manage','iam.user.view','iam.user.manage','iam.role.view',
     'iam.assignment.view','iam.assignment.manage','ops.audit.view']),
  ('principal', array['org.group.view','org.institution.view','org.campus.view','org.department.view',
     'org.authority.view','org.affiliation.view','iam.user.view','iam.assignment.view','ops.audit.view']),
  ('vice_principal', array['org.institution.view','org.campus.view','org.department.view','org.authority.view',
     'org.affiliation.view']),
  ('iqac_coordinator', array['org.institution.view','org.campus.view','org.department.view','org.authority.view',
     'org.affiliation.view']),
  ('accreditation_coordinator', array['org.institution.view','org.campus.view','org.department.view',
     'org.authority.view','org.affiliation.view']),
  ('hod', array['org.institution.view','org.campus.view','org.department.view','org.authority.view']),
  ('faculty', array['org.institution.view','org.campus.view','org.department.view']),
  ('exam_controller', array['org.institution.view','org.campus.view','org.department.view','org.authority.view',
     'org.affiliation.view']),
  ('accounts_officer', array['org.institution.view','org.campus.view']),
  ('admission_officer', array['org.institution.view','org.campus.view','org.department.view','org.authority.view']),
  ('librarian', array['org.institution.view','org.campus.view']),
  ('hr_admin', array['org.institution.view','org.campus.view','org.department.view','iam.user.view']),
  ('placement_officer', array['org.institution.view','org.campus.view','org.department.view']),
  ('student_support', array['org.institution.view','org.campus.view','org.department.view']),
  ('student', array['org.institution.view']),
  ('alumni', array['org.institution.view']),
  ('auditor', array['org.group.view','org.institution.view','org.campus.view','org.department.view',
     'org.authority.view','org.affiliation.view','iam.user.view','iam.role.view','iam.assignment.view',
     'ops.audit.view'])
)
insert into iam.role_permissions (role_id, permission_code)
select r.id, unnest(g.perms) from grants g join iam.roles r on r.code = g.role_code and r.group_id is null;
