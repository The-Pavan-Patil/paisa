export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type InvestmentKind =
  | "mutual_fund"
  | "gold"
  | "fd"
  | "stock"
  | "ppf"
  | "nps"
  | "cash_carry_forward"
  | "other";

export type LedgerSource = "manual" | "import" | "statement_import";

export type ImportBatchStatus =
  | "fetched"
  | "processing"
  | "completed"
  | "failed"
  | "reviewing"
  | "reviewed"
  | "committed";

export type ImportedReviewStatus = "pending" | "imported" | "skipped" | "duplicate" | "ignored";

export type ImportResolutionType =
  | "credit"
  | "expense"
  | "investment"
  | "ignore"
  | "pending"
  | "salary_credit"
  | "additional_credit"
  | "investment_debit"
  | "own_transfer";

/** "always" sorts the payee's rows. "ask" only offers the last choice. */
export type PayeeMode = "always" | "ask";

/** What the model said about a payee. "removed": the owner removed it, so it is never asked again. */
export type PayeeAnswerKind = "category" | "investment" | "own_transfer" | "cannot_tell" | "removed";

export type HoldingType = "fund" | "fd" | "gold" | "other";
export type GoldPurity = "24K" | "22K" | "18K";

export interface Database {
  public: {
    Tables: {
      profiles: {
        Row: {
          id: string;
          email: string | null;
          full_name: string | null;
          employer_name: string | null;
          default_salary_paise: number | null;
          ai_sorting: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id: string;
          email?: string | null;
          full_name?: string | null;
          employer_name?: string | null;
          default_salary_paise?: number | null;
          ai_sorting?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          email?: string | null;
          full_name?: string | null;
          employer_name?: string | null;
          default_salary_paise?: number | null;
          ai_sorting?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      categories: {
        Row: {
          id: string;
          user_id: string;
          name: string;
          is_expense: boolean;
          created_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          name: string;
          is_expense?: boolean;
          created_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          name?: string;
          is_expense?: boolean;
          created_at?: string;
        };
        Relationships: [];
      };
      monthly_salary: {
        Row: {
          id: string;
          user_id: string;
          month: string;
          amount_paise: number;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          month: string;
          amount_paise: number;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          month?: string;
          amount_paise?: number;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      additional_credit_entries: {
        Row: {
          id: string;
          user_id: string;
          month: string;
          amount_paise: number;
          description: string | null;
          source: LedgerSource;
          imported_transaction_id: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          month: string;
          amount_paise: number;
          description?: string | null;
          source?: LedgerSource;
          imported_transaction_id?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          month?: string;
          amount_paise?: number;
          description?: string | null;
          source?: LedgerSource;
          imported_transaction_id?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      expense_entries: {
        Row: {
          id: string;
          user_id: string;
          month: string;
          category_id: string | null;
          amount_paise: number;
          merchant_name: string | null;
          source: LedgerSource;
          imported_transaction_id: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          month: string;
          category_id?: string | null;
          amount_paise: number;
          merchant_name?: string | null;
          source?: LedgerSource;
          imported_transaction_id?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          month?: string;
          category_id?: string | null;
          amount_paise?: number;
          merchant_name?: string | null;
          source?: LedgerSource;
          imported_transaction_id?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      investment_entries: {
        Row: {
          id: string;
          user_id: string;
          month: string;
          kind: InvestmentKind;
          amount_paise: number;
          current_value_paise: number | null;
          scheme_code: string | null;
          grams: string | null;
          purity: string | null;
          maturity_date: string | null;
          maturity_amount_paise: number | null;
          account_source: string | null;
          notes: string | null;
          source: LedgerSource;
          imported_transaction_id: string | null;
          holding_id: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          month: string;
          kind: InvestmentKind;
          amount_paise: number;
          current_value_paise?: number | null;
          scheme_code?: string | null;
          grams?: string | null;
          purity?: string | null;
          maturity_date?: string | null;
          maturity_amount_paise?: number | null;
          account_source?: string | null;
          notes?: string | null;
          source?: LedgerSource;
          imported_transaction_id?: string | null;
          holding_id?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          month?: string;
          kind?: InvestmentKind;
          amount_paise?: number;
          current_value_paise?: number | null;
          scheme_code?: string | null;
          grams?: string | null;
          purity?: string | null;
          maturity_date?: string | null;
          maturity_amount_paise?: number | null;
          account_source?: string | null;
          notes?: string | null;
          source?: LedgerSource;
          imported_transaction_id?: string | null;
          holding_id?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      carry_forward_entries: {
        Row: {
          id: string;
          user_id: string;
          origin_month: string;
          destination_month: string;
          amount_paise: number;
          created_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          origin_month: string;
          destination_month: string;
          amount_paise: number;
          created_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          origin_month?: string;
          destination_month?: string;
          amount_paise?: number;
          created_at?: string;
        };
        Relationships: [];
      };
      month_locks: {
        Row: {
          id: string;
          user_id: string;
          month: string;
          locked_at: string;
          locked_by: string | null;
          reason: string | null;
        };
        Insert: {
          id?: string;
          user_id: string;
          month: string;
          locked_at?: string;
          locked_by?: string | null;
          reason?: string | null;
        };
        Update: {
          id?: string;
          user_id?: string;
          month?: string;
          locked_at?: string;
          locked_by?: string | null;
          reason?: string | null;
        };
        Relationships: [];
      };
      audit_events: {
        Row: {
          id: string;
          user_id: string;
          entity_type: string;
          entity_id: string | null;
          action: string;
          old_value_json: Json | null;
          new_value_json: Json | null;
          source: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          entity_type: string;
          entity_id?: string | null;
          action: string;
          old_value_json?: Json | null;
          new_value_json?: Json | null;
          source?: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          entity_type?: string;
          entity_id?: string | null;
          action?: string;
          old_value_json?: Json | null;
          new_value_json?: Json | null;
          source?: string;
          created_at?: string;
        };
        Relationships: [];
      };
      import_batches: {
        Row: {
          id: string;
          user_id: string;
          source_provider: string;
          source_account_masked: string | null;
          source_filename: string | null;
          month: string | null;
          statement_from: string | null;
          statement_to: string | null;
          opening_balance_paise: number | null;
          closing_balance_paise: number | null;
          statement_check: Json;
          account_holder: string | null;
          fetched_at: string;
          committed_at: string | null;
          status: ImportBatchStatus;
          raw_count: number;
          imported_count: number;
          skipped_count: number;
          duplicate_count: number;
          created_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          source_provider?: string;
          source_account_masked?: string | null;
          source_filename?: string | null;
          month?: string | null;
          statement_from?: string | null;
          statement_to?: string | null;
          opening_balance_paise?: number | null;
          closing_balance_paise?: number | null;
          statement_check?: Json;
          account_holder?: string | null;
          fetched_at?: string;
          committed_at?: string | null;
          status?: ImportBatchStatus;
          raw_count?: number;
          imported_count?: number;
          skipped_count?: number;
          duplicate_count?: number;
          created_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          source_provider?: string;
          source_account_masked?: string | null;
          source_filename?: string | null;
          month?: string | null;
          statement_from?: string | null;
          statement_to?: string | null;
          opening_balance_paise?: number | null;
          closing_balance_paise?: number | null;
          statement_check?: Json;
          account_holder?: string | null;
          fetched_at?: string;
          committed_at?: string | null;
          status?: ImportBatchStatus;
          raw_count?: number;
          imported_count?: number;
          skipped_count?: number;
          duplicate_count?: number;
          created_at?: string;
        };
        Relationships: [];
      };
      imported_transactions: {
        Row: {
          id: string;
          user_id: string;
          batch_id: string;
          upstream_txn_id: string;
          txn_date: string;
          amount_paise: number;
          direction: "credit" | "debit";
          merchant_raw: string | null;
          description_raw: string | null;
          narration_raw: string | null;
          normalized_merchant: string | null;
          detected_type: string | null;
          confidence_score: string | null;
          suggested_category_id: string | null;
          closing_balance_paise: number | null;
          review_status: ImportedReviewStatus;
          resolution_type: ImportResolutionType;
          resolved_category_name: string | null;
          holding_id: string | null;
          payee_key: string | null;
          staging_meta: Json;
          dedup_key: string | null;
          bank_ref: string | null;
          linked_table: string | null;
          linked_row_id: string | null;
          linked_expense_id: string | null;
          linked_credit_id: string | null;
          linked_investment_id: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          batch_id: string;
          upstream_txn_id: string;
          txn_date: string;
          amount_paise: number;
          direction: "credit" | "debit";
          merchant_raw?: string | null;
          description_raw?: string | null;
          narration_raw?: string | null;
          normalized_merchant?: string | null;
          detected_type?: string | null;
          confidence_score?: string | null;
          suggested_category_id?: string | null;
          closing_balance_paise?: number | null;
          review_status?: ImportedReviewStatus;
          resolution_type?: ImportResolutionType;
          resolved_category_name?: string | null;
          holding_id?: string | null;
          payee_key?: string | null;
          staging_meta?: Json;
          dedup_key?: string | null;
          bank_ref?: string | null;
          linked_table?: string | null;
          linked_row_id?: string | null;
          linked_expense_id?: string | null;
          linked_credit_id?: string | null;
          linked_investment_id?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          batch_id?: string;
          upstream_txn_id?: string;
          txn_date?: string;
          amount_paise?: number;
          direction?: "credit" | "debit";
          merchant_raw?: string | null;
          description_raw?: string | null;
          narration_raw?: string | null;
          normalized_merchant?: string | null;
          detected_type?: string | null;
          confidence_score?: string | null;
          suggested_category_id?: string | null;
          closing_balance_paise?: number | null;
          review_status?: ImportedReviewStatus;
          resolution_type?: ImportResolutionType;
          resolved_category_name?: string | null;
          holding_id?: string | null;
          payee_key?: string | null;
          staging_meta?: Json;
          dedup_key?: string | null;
          bank_ref?: string | null;
          linked_table?: string | null;
          linked_row_id?: string | null;
          linked_expense_id?: string | null;
          linked_credit_id?: string | null;
          linked_investment_id?: string | null;
          created_at?: string;
        };
        Relationships: [];
      };
      holdings: {
        Row: {
          id: string;
          user_id: string;
          type: HoldingType;
          name: string;
          scheme_code: string | null;
          sip_amount_paise: number | null;
          sip_day: number | null;
          sip_payee_key: string | null;
          principal_paise: number | null;
          rate_bps: number | null;
          start_date: string | null;
          maturity_date: string | null;
          interest_paid_out: boolean;
          purity: GoldPurity | null;
          opening_units: number | null;
          opening_grams: number | null;
          opening_invested_paise: number | null;
          opening_as_of: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          type: HoldingType;
          name: string;
          scheme_code?: string | null;
          sip_amount_paise?: number | null;
          sip_day?: number | null;
          sip_payee_key?: string | null;
          principal_paise?: number | null;
          rate_bps?: number | null;
          start_date?: string | null;
          maturity_date?: string | null;
          interest_paid_out?: boolean;
          purity?: GoldPurity | null;
          opening_units?: number | null;
          opening_grams?: number | null;
          opening_invested_paise?: number | null;
          opening_as_of?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          type?: HoldingType;
          name?: string;
          scheme_code?: string | null;
          sip_amount_paise?: number | null;
          sip_day?: number | null;
          sip_payee_key?: string | null;
          principal_paise?: number | null;
          rate_bps?: number | null;
          start_date?: string | null;
          maturity_date?: string | null;
          interest_paid_out?: boolean;
          purity?: GoldPurity | null;
          opening_units?: number | null;
          opening_grams?: number | null;
          opening_invested_paise?: number | null;
          opening_as_of?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      payee_choices: {
        Row: {
          id: string;
          user_id: string;
          direction: "credit" | "debit";
          payee_key: string;
          label: string;
          resolution_type: ImportResolutionType;
          category_id: string | null;
          holding_id: string | null;
          mode: PayeeMode | null;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          direction: "credit" | "debit";
          payee_key: string;
          label: string;
          resolution_type: ImportResolutionType;
          category_id?: string | null;
          holding_id?: string | null;
          mode?: PayeeMode | null;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          direction?: "credit" | "debit";
          payee_key?: string;
          label?: string;
          resolution_type?: ImportResolutionType;
          category_id?: string | null;
          holding_id?: string | null;
          mode?: PayeeMode | null;
          updated_at?: string;
        };
        Relationships: [];
      };
      payee_answers: {
        Row: {
          id: string;
          user_id: string;
          payee_key: string;
          label: string;
          kind: PayeeAnswerKind;
          category_id: string | null;
          confidence: number | null;
          model: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          payee_key: string;
          label: string;
          kind: PayeeAnswerKind;
          category_id?: string | null;
          confidence?: number | null;
          model?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          payee_key?: string;
          label?: string;
          kind?: PayeeAnswerKind;
          category_id?: string | null;
          confidence?: number | null;
          model?: string | null;
          created_at?: string;
        };
        Relationships: [];
      };
      price_snapshots: {
        Row: {
          id: string;
          user_id: string;
          instrument_key: string;
          price_paise: number;
          as_of: string;
          provider: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          instrument_key: string;
          price_paise: number;
          as_of?: string;
          provider: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          instrument_key?: string;
          price_paise?: number;
          as_of?: string;
          provider?: string;
          created_at?: string;
        };
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: {
      close_month: {
        Args: { p_month: string };
        Returns: { carry_forward_id: string; destination_month: string; amount_paise: number }[];
      };
      investment_totals_by_kind: {
        Args: { p_user_id: string };
        Returns: { kind: InvestmentKind; total_paise: number }[];
      };
      reopen_months_from: {
        Args: { p_month: string };
        Returns: string[];
      };
      sip_due: {
        Args: { p_day: number; p_date: string };
        Returns: string | null;
      };
      stage_statement_import: {
        Args: { p_batch: Json; p_rows: Json };
        Returns: {
          batch_id: string;
          total: number;
          new: number;
          repeats: number;
          waiting: { batch_id: string; rows: number }[];
        };
      };
      commit_statement_import_batch: {
        Args: { p_batch_id: string; p_ids: string[]; p_salary_choices?: Json };
        Returns:
          | {
              status: "saved";
              saved: number;
              left_out: number;
              waiting: number;
              salary: {
                month: string;
                outcome: "set" | "confirmed" | "kept" | "updated" | "extra_credit";
                moved_paise?: number;
              }[];
            }
          | {
              status: "salary_choice_needed";
              rows: { id: string; month: string; current_paise: number; statement_paise: number }[];
            }
          | { status: "category_needed"; ids: string[] }
          | { status: "holding_needed"; ids: string[] }
          | { status: "month_closed"; months: string[] }
          | { status: "rows_not_found"; ids: string[] };
      };
      save_import_review: {
        Args: { p_batch_id: string; p_patches: Json };
        Returns: Database["public"]["Tables"]["imported_transactions"]["Row"][];
      };
      delete_holding: {
        Args: { p_id: string };
        Returns: { status: "deleted" } | { status: "in_use"; entries: number } | { status: "not_found" };
      };
      correct_saved_payments: {
        Args: {
          p_id: string;
          p_other_ids: string[];
          p_type: ImportResolutionType;
          p_category_id: string | null;
          p_holding_id: string | null;
          p_payee_key: string | null;
          p_remember: boolean;
          p_mode?: PayeeMode | null;
        };
        Returns:
          | { status: "corrected"; changed: number; closed_others: number; remembered: boolean }
          | { status: "not_found" }
          | { status: "month_closed"; months: string[] }
          | { status: "category_needed" }
          | { status: "holding_needed" };
      };
      set_payee_mode: {
        Args: { p_direction: "credit" | "debit"; p_payee_key: string; p_mode: PayeeMode };
        Returns: { status: "saved" } | { status: "not_found" };
      };
      forget_payee: {
        Args: { p_direction: "credit" | "debit"; p_payee_key: string };
        Returns: { status: "forgotten" } | { status: "not_found" };
      };
      undo_statement_import_batch: {
        Args: { p_batch_id: string };
        Returns:
          | { status: "done"; removed: number }
          | { status: "nothing_to_undo" }
          | { status: "too_late" }
          | { status: "month_closed"; months: string[] };
      };
      delete_statement_import_batch: {
        Args: { p_batch_id: string };
        Returns:
          | { status: "done"; removed: number }
          | { status: "nothing_to_undo" }
          | { status: "too_late" }
          | { status: "month_closed"; months: string[] };
      };
    };
    Enums: {
      investment_kind: InvestmentKind;
      ledger_source: LedgerSource;
      import_batch_status: ImportBatchStatus;
      imported_review_status: ImportedReviewStatus;
      import_resolution_type: ImportResolutionType;
    };
    CompositeTypes: Record<string, never>;
  };
}
