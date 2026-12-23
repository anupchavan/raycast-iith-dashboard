export type OtpChallenge = {
  otp_required?: boolean;
  challenge_id?: string;
  masked_destination?: string;
  message?: string;
};

export type Tokens = {
  access_token: string;
  refresh_token: string;
  token_type?: string;
  session_id?: string;
};

export type Me = {
  id: string;
  name: string;
  email: string;
  program?: string;
  department?: string;
  batch?: string;
  role?: string;
};

export type Windows = {
  registration_opens_at?: string | null;
  registration_closes_at?: string | null;
  registration_open?: boolean;
  add_drop_opens_at?: string | null;
  add_closes_at?: string | null;
  drop_closes_at?: string | null;
  add_open?: boolean;
  drop_open?: boolean;
  timezone?: string;
};

export type MyCourse = {
  id: string;
  course_code: string;
  course_name: string;
  credits: number;
  period_name: string;
  period_order: number;
  semester?: string;
  academic_year?: string;
  slot?: string | null;
  segment_code?: string | null;
  elective_type?: string | null;
  registration_classification?: string | null;
  registration_status?: string | null;
  registration_type?: string | null;
  instructor_name?: string | null;
  coordinator_name?: string | null;
  faculty_name?: string | null;
  offering_id?: string;
  is_backlog?: boolean;
  slot_blocks?: { location?: string | null; slot_code?: string | null; time_range?: string | null }[];
  windows?: Windows;
};

export type TimetableItem = {
  course_code: string;
  course_name: string;
  credits?: number;
  day_pattern?: string | null;
  location?: string | null;
  venue?: string | null;
  slot_code?: string | null;
  segment_code?: string | null;
  time_range?: string | null;
  offering_id?: string;
};

export type Timetable = { items: TimetableItem[]; period_name: string; total: number };

export type SegmentWindow = Windows & { segment_code: string };

export type CurrentPeriod = {
  period_name: string;
  semester?: string;
  academic_year?: string;
  registration_open?: boolean;
  add_drop_open?: boolean;
  segment_windows?: SegmentWindow[];
};

/** One entry of `GET …/periods`: the periods open for registration (pre-registration included). */
export type OpenPeriod = {
  period_name: string;
  semester?: string | null;
  academic_year?: string | null;
  segment_windows?: SegmentWindow[];
};

export type Draft = {
  period_name: string;
  pending: DraftItem[];
  updated_at?: string;
};

export type DraftItem = {
  id?: string;
  /** "add" or "drop". */
  action?: string;
  offering_id?: string;
  course_code?: string;
  course_name?: string;
  credits?: number | null;
  basket_id?: string;
  location?: string | null;
  registration_type?: string | null;
  queued_at?: string | null;
};

export type RegistrationActivity = {
  items: { action: string; at: string; by?: string; course_code: string; period_name: string }[];
  total: number;
};

export type FeedbackPeriod = { period_name: string; semester?: string; academic_year?: string };

export type FeedbackItem = {
  offering_id: string;
  course_code: string;
  course_name: string;
  course_type?: string;
  faculty: { emp_id: string; name: string }[];
  feedback_open: boolean;
  feedback_opens_at?: string | null;
  feedback_closes_at?: string | null;
  mandatory: boolean;
  submitted: boolean;
  rated_instructor_emp_ids?: string[];
  unrated_instructor_emp_ids?: string[];
};

export type FeedbackPending = { items: FeedbackItem[]; pending_mandatory: FeedbackItem[]; period_name: string };

export type GradesVisibility = {
  can_view_grades: boolean;
  grades: { course_code: string; course_name: string; letter_grade: string }[];
  pending: { course_code?: string; course_name?: string }[];
  undeclared: { course_code?: string; course_name?: string }[];
  period_name: string;
};

// ---------- Registration ----------

export type Offering = {
  offering_id: string;
  course_code: string;
  course_name: string;
  credits: number | null;
  department_id?: string | null;
  slot_code?: string | null;
  slot_time_range?: string | null;
  segment_code?: string | null;
  location?: string | null;
  registered_count?: number | null;
  capacity?: number | null;
  eligible?: boolean;
  ineligibility_code?: string | number | null;
  ineligibility_message?: string | null;
  requires_backlog?: boolean;
  credits_variable?: boolean;
  min_credits?: number | null;
  max_credits?: number | null;
  course_name_variable?: boolean;
  prerequisite_course_codes?: string[] | null;
  windows?: Windows;
};

export type Available = { items: Offering[]; total: number };

export type Validation = {
  eligible: boolean;
  code?: string | null;
  message?: string | null;
  checks?: { name: string; passed: boolean; message?: string | null }[] | null;
};
export type QueueResult = { ok: boolean; validation?: Validation | null; draft?: Draft | null };
export type SubmitResult = { ok: boolean; submission?: { summary?: string | null } | null };

// ---------- Feedback form ----------

export type LikertQuestion = {
  id: string;
  text: string;
  required?: boolean;
  options: { label: string; value: number }[];
};

export type FeedbackForm = FeedbackItem & {
  can_rate_more?: boolean;
  template: {
    page_intro?: string;
    course: {
      title: string;
      intro?: string;
      questions: LikertQuestion[];
      comments: { label: string; max_length?: number };
    };
    instructor: {
      title: string;
      intro?: string;
      questions: LikertQuestion[];
      comments: { label: string; max_length?: number };
    };
  };
};

export type FeedbackSubmission = {
  course_answers: Record<string, number>;
  course_comments: string;
  instructors: { emp_id: string; answers: Record<string, number>; comments: string }[];
};
