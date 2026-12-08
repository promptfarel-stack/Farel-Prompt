export type ModuleKey =
  | 'dashboard'
  | 'master-data'
  | 'archives'
  | 'incoming-letters'
  | 'outgoing-letters'
  | 'compose-letter'
  | 'letterheads'
  | 'students'
  | 'attendance-daily'
  | 'attendance-subject'
  | 'attendance-custom'
  | 'attendance-holidays'
  | 'attendance-reports'
  | 'global-search'
  | 'users'
  | 'backups'
  | 'activity-logs'
  | 'settings';

export interface AuthUser {
  id: number;
  username: string;
  fullName: string;
  email: string | null;
  nip: string | null;
  position: string | null;
  roleId: number;
  roleCode: 'admin' | 'kepala_sekolah' | 'guru' | 'guru_mapel' | 'staf' | string;
  roleName: string;
  assignedClassIds: number[];
  assignedSubjectIds?: number[];
  teacherStaffId?: number | null;
  avatarPath: string | null;
  permissions: string[];
}

export type SchoolSettings = Record<string, string>;

export interface ToastMessage {
  id: string;
  type: 'success' | 'error' | 'info';
  text: string;
}

export interface AcademicYear {
  id: number;
  name: string;
  active_semester: 'Ganjil' | 'Genap';
  is_active: number;
  start_date?: string | null;
  end_date?: string | null;
}

export interface SchoolClass {
  id: number;
  name: string;
  grade_level: number;
  academic_year_id: number;
  academic_year_name: string;
  homeroom_teacher: string | null;
  homeroom_nip?: string | null;
  student_count?: number;
}

export interface TeacherStaff {
  id: number;
  nip: string | null;
  nuptk: string | null;
  nrk: string | null;
  full_name: string;
  category: 'guru_kelas' | 'guru_mapel' | 'tendik' | 'kepala_sekolah';
  position: string | null;
  employment_status: string | null;
  email: string | null;
  phone: string | null;
  user_id: number | null;
  is_active: number;
  created_at?: string;
  updated_at?: string;
}

export interface SubjectItem {
  id: number;
  code: string;
  name: string;
  category: string;
  is_active: number;
}

export interface TeacherSubjectAssignment {
  id: number;
  teacher_id: number;
  teacher_name?: string;
  teacher_nip?: string | null;
  subject_id: number;
  subject_code?: string;
  subject_name?: string;
  class_id: number;
  class_name?: string;
  academic_year_id: number;
  academic_year_name?: string;
  semester: 'Ganjil' | 'Genap';
  day_of_week: string | null;
  time_slot: string | null;
  notes: string | null;
  is_active: number;
}

export interface SchoolHoliday {
  id: number;
  title: string;
  start_date: string;
  end_date: string;
  holiday_type: string;
  scope: 'all' | 'classes';
  class_ids: number[];
  description: string | null;
  created_at?: string;
}

export interface LetterheadConfigJson {
  leftLogoWidthPx?: number;
  rightLogoWidthPx?: number;
  fontSizeLine1Pt?: number;
  fontSizeLine2Pt?: number;
  fontSizeLine3Pt?: number;
  fontSizeAddressPt?: number;
  lineSpacing?: number;
  alignment?: 'center' | 'left';
  photo1ExactHeader?: boolean;
}

export interface Letterhead {
  id: number;
  code: string;
  name: string;
  is_default: number;
  mode: 'template' | 'custom_image';
  line1: string;
  line2: string | null;
  line3: string;
  address_line1: string;
  address_line2: string | null;
  postal_code: string | null;
  phone: string | null;
  email: string | null;
  show_npsn: number;
  show_postal_right: number;
  left_logo_path: string | null;
  right_logo_path: string | null;
  show_right_logo: number;
  custom_image_path: string | null;
  rule_style: 'single' | 'double' | 'triple';
  font_family: 'times' | 'sans';
  config: LetterheadConfigJson;
  is_active: number;
}

export type PaperSizeOption = 'A4' | 'F4' | 'Legal' | 'Custom';

export interface LetterPageConfig {
  paperSize: PaperSizeOption;
  orientation: 'portrait' | 'landscape';
  customWidthMm?: number;
  customHeightMm?: number;
  marginTopMm: number;
  marginBottomMm: number;
  marginLeftMm: number;
  marginRightMm: number;
  headerText?: string;
  footerText?: string;
  showPageNumbers: boolean;
  kopFirstPageOnly: boolean;
  fontSizePt?: number;
  lineHeight?: number;
  layoutVariant?: 'standard' | 'photo_mutasi' | 'photo_crm' | 'sp_siswa';
  inspectorCheckBoxText?: string;
}

export interface LetterSignerItem {
  id: string;
  slot: 'primary_right' | 'top_left' | 'top_right' | 'bottom_left' | 'bottom_right' | 'center';
  prefix?: string;
  title: string;
  name: string;
  nip?: string;
  extraTopLines?: string[];
  showDate?: boolean;
  showStamp?: boolean;
  showSignature?: boolean;
}

export interface LetterTableColumn {
  key: string;
  label: string;
  widthWeight?: number;
  widthPercent?: number;
  align?: 'left' | 'center' | 'right';
  studentField?:
    | 'full_name'
    | 'nis'
    | 'nisn'
    | 'class_name'
    | 'birth_info'
    | 'parent_name'
    | 'address'
    | 'gender';
}

export interface LetterTableMerge {
  row: number;
  col: number;
  rowspan: number;
  colspan: number;
}

export interface LetterTableCellStyle {
  bold?: boolean;
  italic?: boolean;
  align?: 'left' | 'center' | 'right';
  bgColor?: string;
}

export interface LetterTableConfig {
  defaultRowCount: number;
  columns: LetterTableColumn[];
}

export interface LetterTableData {
  enabled: boolean;
  rowCount: number;
  columns: LetterTableColumn[];
  rows: Array<Record<string, string>>;
  widthMode?: 'auto' | 'manual';
  borderStyle?: 'solid' | 'minimal' | 'none';
  headerBgColor?: string;
  fontSizePt?: number;
  rowPaddingPx?: number;
  rowHeightPx?: number;
  showRowNumbers?: boolean;
  mergedCells?: LetterTableMerge[];
  cellStyles?: Record<string, LetterTableCellStyle>;
}

export interface LetterTemplate {
  id: number;
  code: string;
  name: string;
  description?: string | null;
  category: 'standard' | 'sp' | 'table';
  layout_style: 'centered_title' | 'official_memo';
  default_paper_size?: PaperSizeOption;
  default_nature: string;
  default_opening: string;
  default_body_html: string;
  default_closing: string;
  table_config?: LetterTableConfig | null;
  page_config?: Partial<LetterPageConfig> | null;
  requires_headmaster_approval: number;
}

export interface OutgoingLetter {
  id: number;
  letter_type: string;
  template_id: number | null;
  letterhead_id?: number | null;
  layout_style: 'centered_title' | 'official_memo';
  paper_size?: PaperSizeOption;
  kop_first_page_only?: number;
  page_config?: LetterPageConfig | null;
  signers?: LetterSignerItem[] | null;
  sp_meta?: {
    level?: 'SP 1' | 'SP 2' | 'SP 3';
    student_id?: number | null;
    student_name?: string;
    class_name?: string;
    violation_category?: string;
    violation_date?: string;
    parent_summon_date?: string;
  } | null;
  letter_number: string | null;
  numbering_mode: 'auto' | 'manual';
  letter_code: string;
  nature: string | null;
  attachment_text: string | null;
  subject: string;
  letter_date: string;
  recipient_name: string | null;
  recipient_address: string | null;
  opening_salutation: string | null;
  body_html: string;
  table_data?: LetterTableData | null;
  closing_text: string | null;
  signer_name: string;
  signer_title: string;
  signer_nip: string | null;
  cc_list: string | null;
  include_digital_signature: number;
  include_stamp: number;
  status: string;
  requires_approval: number;
  created_by_name: string;
  created_at: string;
  updated_at?: string;
}

export interface AttendancePrintSettings {
  paper_size: 'F4' | 'A4';
  orientation: 'landscape' | 'portrait';
  fit_one_page: boolean;
  shrink_percent: number;
  row_height_px: number;
  font_size_pt: number;
  margin_top_mm: number;
  margin_bottom_mm: number;
  margin_left_mm: number;
  margin_right_mm: number;
  show_totals: boolean;
  show_signatures: boolean;
  show_holidays_gray: boolean;
}

export interface CustomAttendanceColumn {
  key: string;
  label: string;
  widthPercent: number;
  align: 'left' | 'center' | 'right';
  required?: boolean;
  sourceField?: 'full_name' | 'nis' | 'nisn' | 'class_name' | 'gender' | 'signature' | 'status' | 'score' | 'notes' | 'custom';
}

export interface CustomAttendanceTemplate {
  id: number;
  code: string;
  name: string;
  activity_type: string;
  description: string | null;
  columns: CustomAttendanceColumn[];
  default_row_height: number;
  is_active: number;
}

export interface CustomAttendanceSheet {
  id: number;
  template_id: number | null;
  title: string;
  activity_type: string;
  activity_date: string;
  location: string | null;
  subject_name: string | null;
  examiner_name: string | null;
  academic_year_id: number | null;
  semester: string;
  class_ids: number[];
  columns: CustomAttendanceColumn[];
  rows: Array<Record<string, string>>;
  notes: string | null;
  created_by_name: string;
  created_at: string;
  updated_at: string;
}


