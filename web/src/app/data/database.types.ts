export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type Database = {
  public: {
    Tables: {
      club_members: {
        Row: {
          club_id: string;
          created_at: string;
          id: string;
          invited_by: string | null;
          member_since: string;
          mood_visible_default: boolean;
          role: Database['public']['Enums']['member_role'];
          status: Database['public']['Enums']['member_status'];
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          club_id: string;
          created_at?: string;
          id?: string;
          invited_by?: string | null;
          member_since?: string;
          mood_visible_default?: boolean;
          role?: Database['public']['Enums']['member_role'];
          status?: Database['public']['Enums']['member_status'];
          updated_at?: string;
          user_id: string;
        };
        Update: {
          club_id?: string;
          created_at?: string;
          id?: string;
          invited_by?: string | null;
          member_since?: string;
          mood_visible_default?: boolean;
          role?: Database['public']['Enums']['member_role'];
          status?: Database['public']['Enums']['member_status'];
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'club_members_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'club_members_invited_by_fkey';
            columns: ['invited_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'club_members_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      club_settings: {
        Row: {
          club_id: string;
          created_at: string;
          schedule: NonNullable<Json>;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          club_id: string;
          created_at?: string;
          schedule?: NonNullable<Json>;
          updated_at?: string;
        };
        Update: {
          club_id?: string;
          created_at?: string;
          schedule?: NonNullable<Json>;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'club_settings_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: true;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
        ];
      };
      clubs: {
        Row: {
          created_at: string;
          id: string;
          name: string;
          timezone: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          name: string;
          timezone?: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          id?: string;
          name?: string;
          timezone?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      discussion_topic_votes: {
        Row: {
          created_at: string;
          topic_id: string;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          topic_id: string;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          created_at?: string;
          topic_id?: string;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'discussion_topic_votes_topic_id_fkey';
            columns: ['topic_id'];
            isOneToOne: false;
            referencedRelation: 'discussion_topics';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'discussion_topic_votes_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      discussion_topics: {
        Row: {
          club_id: string;
          created_at: string;
          details: string;
          event_id: string;
          id: string;
          proposed_by: string | null;
          selected: boolean;
          title: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          club_id: string;
          created_at?: string;
          details?: string;
          event_id: string;
          id?: string;
          proposed_by?: string | null;
          selected?: boolean;
          title: string;
          updated_at?: string;
        };
        Update: {
          club_id?: string;
          created_at?: string;
          details?: string;
          event_id?: string;
          id?: string;
          proposed_by?: string | null;
          selected?: boolean;
          title?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'discussion_topics_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'discussion_topics_event_id_fkey';
            columns: ['event_id'];
            isOneToOne: false;
            referencedRelation: 'events';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'discussion_topics_proposed_by_fkey';
            columns: ['proposed_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      event_attendance: {
        Row: {
          created_at: string;
          event_id: string;
          rsvp: Database['public']['Enums']['rsvp_state'];
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          event_id: string;
          rsvp: Database['public']['Enums']['rsvp_state'];
          updated_at?: string;
          user_id: string;
        };
        Update: {
          created_at?: string;
          event_id?: string;
          rsvp?: Database['public']['Enums']['rsvp_state'];
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'event_attendance_event_id_fkey';
            columns: ['event_id'];
            isOneToOne: false;
            referencedRelation: 'events';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'event_attendance_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      events: {
        Row: {
          cancel_reason: string | null;
          cancelled_at: string | null;
          category: Database['public']['Enums']['event_category'];
          club_id: string;
          created_at: string;
          created_by: string | null;
          description: string;
          ends_at: string | null;
          external_url: string | null;
          host_id: string | null;
          id: string;
          location: string;
          organizer_id: string | null;
          request_id: string;
          starts_at: string;
          status: Database['public']['Enums']['event_status'];
          title: string;
          updated_at: string;
          week_start: string;
          can_manage_event: boolean | null;
          event_audience: string[] | null;
          event_end: string | null;
          format_event_when: string | null;
        };
        ComputedFields: 'can_manage_event' | 'event_audience' | 'event_end' | 'format_event_when';
        Insert: {
          cancel_reason?: string | null;
          cancelled_at?: string | null;
          category?: Database['public']['Enums']['event_category'];
          club_id: string;
          created_at?: string;
          created_by?: string | null;
          description?: string;
          ends_at?: string | null;
          external_url?: string | null;
          host_id?: string | null;
          id?: string;
          location?: string;
          organizer_id?: string | null;
          request_id: string;
          starts_at: string;
          status?: Database['public']['Enums']['event_status'];
          title: string;
          updated_at?: string;
          week_start: string;
        };
        Update: {
          cancel_reason?: string | null;
          cancelled_at?: string | null;
          category?: Database['public']['Enums']['event_category'];
          club_id?: string;
          created_at?: string;
          created_by?: string | null;
          description?: string;
          ends_at?: string | null;
          external_url?: string | null;
          host_id?: string | null;
          id?: string;
          location?: string;
          organizer_id?: string | null;
          request_id?: string;
          starts_at?: string;
          status?: Database['public']['Enums']['event_status'];
          title?: string;
          updated_at?: string;
          week_start?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'events_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'events_created_by_fkey';
            columns: ['created_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'events_host_id_fkey';
            columns: ['host_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'events_organizer_id_fkey';
            columns: ['organizer_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      invitations: {
        Row: {
          accepted_at: string | null;
          accepted_by: string | null;
          club_id: string;
          created_at: string;
          email: string | null;
          expires_at: string;
          id: string;
          invited_by: string | null;
          invited_name: string | null;
          revoked_at: string | null;
          token: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          accepted_at?: string | null;
          accepted_by?: string | null;
          club_id: string;
          created_at?: string;
          email?: string | null;
          expires_at?: string;
          id?: string;
          invited_by?: string | null;
          invited_name?: string | null;
          revoked_at?: string | null;
          token?: string;
          updated_at?: string;
        };
        Update: {
          accepted_at?: string | null;
          accepted_by?: string | null;
          club_id?: string;
          created_at?: string;
          email?: string | null;
          expires_at?: string;
          id?: string;
          invited_by?: string | null;
          invited_name?: string | null;
          revoked_at?: string | null;
          token?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'invitations_accepted_by_fkey';
            columns: ['accepted_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'invitations_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'invitations_invited_by_fkey';
            columns: ['invited_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      notifications: {
        Row: {
          body: string;
          category: string;
          club_id: string;
          created_at: string;
          dedupe_key: string;
          id: string;
          read_at: string | null;
          title: string;
          url: string | null;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          body?: string;
          category: string;
          club_id: string;
          created_at?: string;
          dedupe_key: string;
          id?: string;
          read_at?: string | null;
          title: string;
          url?: string | null;
          user_id: string;
        };
        Update: {
          body?: string;
          category?: string;
          club_id?: string;
          created_at?: string;
          dedupe_key?: string;
          id?: string;
          read_at?: string | null;
          title?: string;
          url?: string | null;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'notifications_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'notifications_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      organizer_assignments: {
        Row: {
          assigned_by: string | null;
          club_id: string;
          created_at: string;
          id: string;
          note: string | null;
          rotation_position: number | null;
          rotation_user_id: string | null;
          source: Database['public']['Enums']['assignment_source'];
          status: Database['public']['Enums']['assignment_status'];
          updated_at: string;
          user_id: string;
          week_id: string;
        };
        ComputedFields: never;
        Insert: {
          assigned_by?: string | null;
          club_id: string;
          created_at?: string;
          id?: string;
          note?: string | null;
          rotation_position?: number | null;
          rotation_user_id?: string | null;
          source: Database['public']['Enums']['assignment_source'];
          status?: Database['public']['Enums']['assignment_status'];
          updated_at?: string;
          user_id: string;
          week_id: string;
        };
        Update: {
          assigned_by?: string | null;
          club_id?: string;
          created_at?: string;
          id?: string;
          note?: string | null;
          rotation_position?: number | null;
          rotation_user_id?: string | null;
          source?: Database['public']['Enums']['assignment_source'];
          status?: Database['public']['Enums']['assignment_status'];
          updated_at?: string;
          user_id?: string;
          week_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'organizer_assignments_assigned_by_fkey';
            columns: ['assigned_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'organizer_assignments_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'organizer_assignments_rotation_user_id_fkey';
            columns: ['rotation_user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'organizer_assignments_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'organizer_assignments_week_id_fkey';
            columns: ['week_id'];
            isOneToOne: true;
            referencedRelation: 'weeks';
            referencedColumns: ['id'];
          },
        ];
      };
      organizer_rotation: {
        Row: {
          club_id: string;
          created_at: string;
          eligible: boolean;
          position: number;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          club_id: string;
          created_at?: string;
          eligible?: boolean;
          position: number;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          club_id?: string;
          created_at?: string;
          eligible?: boolean;
          position?: number;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'organizer_rotation_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'organizer_rotation_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      profiles: {
        Row: {
          avatar_path: string | null;
          avatar_url: string | null;
          birthday: string | null;
          created_at: string;
          email: string;
          first_name: string;
          id: string;
          last_name: string;
          theme: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          avatar_path?: string | null;
          avatar_url?: string | null;
          birthday?: string | null;
          created_at?: string;
          email: string;
          first_name?: string;
          id: string;
          last_name?: string;
          theme?: string;
          updated_at?: string;
        };
        Update: {
          avatar_path?: string | null;
          avatar_url?: string | null;
          birthday?: string | null;
          created_at?: string;
          email?: string;
          first_name?: string;
          id?: string;
          last_name?: string;
          theme?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      scheduled_job_runs: {
        Row: {
          club_id: string;
          job_key: string;
          period_key: string;
          ran_at: string;
          result: Json | null;
        };
        ComputedFields: never;
        Insert: {
          club_id: string;
          job_key: string;
          period_key: string;
          ran_at?: string;
          result?: Json | null;
        };
        Update: {
          club_id?: string;
          job_key?: string;
          period_key?: string;
          ran_at?: string;
          result?: Json | null;
        };
        Relationships: [
          {
            foreignKeyName: 'scheduled_job_runs_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
        ];
      };
      weekly_availability: {
        Row: {
          created_at: string;
          day: number;
          state: Database['public']['Enums']['availability_state'];
          updated_at: string;
          user_id: string;
          week_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          day: number;
          state: Database['public']['Enums']['availability_state'];
          updated_at?: string;
          user_id: string;
          week_id: string;
        };
        Update: {
          created_at?: string;
          day?: number;
          state?: Database['public']['Enums']['availability_state'];
          updated_at?: string;
          user_id?: string;
          week_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'weekly_availability_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'weekly_availability_week_id_fkey';
            columns: ['week_id'];
            isOneToOne: false;
            referencedRelation: 'weeks';
            referencedColumns: ['id'];
          },
        ];
      };
      weekly_moods: {
        Row: {
          comment: string | null;
          created_at: string;
          is_visible: boolean;
          score: number;
          updated_at: string;
          user_id: string;
          week_id: string;
        };
        ComputedFields: never;
        Insert: {
          comment?: string | null;
          created_at?: string;
          is_visible?: boolean;
          score: number;
          updated_at?: string;
          user_id: string;
          week_id: string;
        };
        Update: {
          comment?: string | null;
          created_at?: string;
          is_visible?: boolean;
          score?: number;
          updated_at?: string;
          user_id?: string;
          week_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'weekly_moods_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'weekly_moods_week_id_fkey';
            columns: ['week_id'];
            isOneToOne: false;
            referencedRelation: 'weeks';
            referencedColumns: ['id'];
          },
        ];
      };
      weeks: {
        Row: {
          closes_at: string;
          club_id: string;
          created_at: string;
          deadline_at: string;
          id: string;
          opens_at: string;
          updated_at: string;
          week_start: string;
        };
        ComputedFields: never;
        Insert: {
          closes_at: string;
          club_id: string;
          created_at?: string;
          deadline_at: string;
          id?: string;
          opens_at: string;
          updated_at?: string;
          week_start: string;
        };
        Update: {
          closes_at?: string;
          club_id?: string;
          created_at?: string;
          deadline_at?: string;
          id?: string;
          opens_at?: string;
          updated_at?: string;
          week_start?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'weeks_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
        ];
      };
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      accept_invitation_token: { Args: { p_token: string }; Returns: string };
      active_member_ids: { Args: { p_club_id: string }; Returns: string[] };
      assign_organizer: {
        Args: { p_week_id: string };
        Returns: {
          assigned_by: string | null;
          club_id: string;
          created_at: string;
          id: string;
          note: string | null;
          rotation_position: number | null;
          rotation_user_id: string | null;
          source: Database['public']['Enums']['assignment_source'];
          status: Database['public']['Enums']['assignment_status'];
          updated_at: string;
          user_id: string;
          week_id: string;
        };
        SetofOptions: {
          from: '*';
          to: 'organizer_assignments';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      bootstrap_club: { Args: { p_admin_email: string; p_club_name: string }; Returns: string };
      can_access_week: { Args: { p_week_id: string }; Returns: boolean };
      can_create_event: {
        Args: {
          p_category: Database['public']['Enums']['event_category'];
          p_club_id: string;
          p_starts_at: string;
        };
        Returns: boolean;
      };
      can_manage_event: {
        Args: {
          p_event: Omit<
            Database['public']['Tables']['events']['Row'],
            Database['public']['Tables']['events']['ComputedFields']
          >;
        };
        Returns: boolean;
      };
      can_read_avatar_folder: { Args: { p_folder: string }; Returns: boolean };
      cancel_event: {
        Args: { p_event_id: string; p_reason?: string };
        Returns: {
          cancel_reason: string | null;
          cancelled_at: string | null;
          category: Database['public']['Enums']['event_category'];
          club_id: string;
          created_at: string;
          created_by: string | null;
          description: string;
          ends_at: string | null;
          external_url: string | null;
          host_id: string | null;
          id: string;
          location: string;
          organizer_id: string | null;
          request_id: string;
          starts_at: string;
          status: Database['public']['Enums']['event_status'];
          title: string;
          updated_at: string;
          week_start: string;
        };
        SetofOptions: {
          from: '*';
          to: 'events';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      claim_job: {
        Args: { p_club_id: string; p_job_key: string; p_period_key: string };
        Returns: boolean;
      };
      club_week_start: { Args: { p_at?: string; p_club_id: string }; Returns: string };
      compute_week_summary: { Args: { p_week_id: string }; Returns: Json };
      create_event: {
        Args: {
          p_category: Database['public']['Enums']['event_category'];
          p_club_id: string;
          p_description: string;
          p_ends_at: string;
          p_external_url: string;
          p_host_id: string;
          p_location: string;
          p_request_id: string;
          p_starts_at: string;
          p_title: string;
        };
        Returns: {
          cancel_reason: string | null;
          cancelled_at: string | null;
          category: Database['public']['Enums']['event_category'];
          club_id: string;
          created_at: string;
          created_by: string | null;
          description: string;
          ends_at: string | null;
          external_url: string | null;
          host_id: string | null;
          id: string;
          location: string;
          organizer_id: string | null;
          request_id: string;
          starts_at: string;
          status: Database['public']['Enums']['event_status'];
          title: string;
          updated_at: string;
          week_start: string;
        };
        SetofOptions: {
          from: '*';
          to: 'events';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      create_invitation: {
        Args: { p_club_id: string; p_email?: string; p_name?: string };
        Returns: {
          accepted_at: string | null;
          accepted_by: string | null;
          club_id: string;
          created_at: string;
          email: string | null;
          expires_at: string;
          id: string;
          invited_by: string | null;
          invited_name: string | null;
          revoked_at: string | null;
          token: string;
          updated_at: string;
        };
        SetofOptions: {
          from: '*';
          to: 'invitations';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      day_name: { Args: { p_day: number }; Returns: string };
      delete_topic: { Args: { p_topic_id: string }; Returns: undefined };
      enqueue_notifications: {
        Args: {
          p_body: string;
          p_category: string;
          p_club_id: string;
          p_dedupe_key: string;
          p_title: string;
          p_url: string;
          p_user_ids: string[];
        };
        Returns: number;
      };
      ensure_current_week: {
        Args: { p_club_id: string };
        Returns: {
          closes_at: string;
          club_id: string;
          created_at: string;
          deadline_at: string;
          id: string;
          opens_at: string;
          updated_at: string;
          week_start: string;
        };
        SetofOptions: {
          from: '*';
          to: 'weeks';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      ensure_week: {
        Args: { p_club_id: string; p_week_start: string };
        Returns: {
          closes_at: string;
          club_id: string;
          created_at: string;
          deadline_at: string;
          id: string;
          opens_at: string;
          updated_at: string;
          week_start: string;
        };
        SetofOptions: {
          from: '*';
          to: 'weeks';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      event_audience: {
        Args: {
          p_event: Omit<
            Database['public']['Tables']['events']['Row'],
            Database['public']['Tables']['events']['ComputedFields']
          >;
        };
        Returns: string[];
      };
      event_end: {
        Args: {
          p_event: Omit<
            Database['public']['Tables']['events']['Row'],
            Database['public']['Tables']['events']['ComputedFields']
          >;
        };
        Returns: string;
      };
      format_event_when: {
        Args: {
          p_event: Omit<
            Database['public']['Tables']['events']['Row'],
            Database['public']['Tables']['events']['ComputedFields']
          >;
        };
        Returns: string;
      };
      get_invitation: { Args: { p_token: string }; Returns: Json };
      is_club_admin: { Args: { p_club_id: string }; Returns: boolean };
      is_club_member: { Args: { p_club_id: string }; Returns: boolean };
      next_in_rotation: {
        Args: { p_after_position: number; p_club_id: string };
        Returns: {
          rotation_position: number;
          user_id: string;
        }[];
      };
      open_topic_event: {
        Args: { p_event_id: string };
        Returns: {
          cancel_reason: string | null;
          cancelled_at: string | null;
          category: Database['public']['Enums']['event_category'];
          club_id: string;
          created_at: string;
          created_by: string | null;
          description: string;
          ends_at: string | null;
          external_url: string | null;
          host_id: string | null;
          id: string;
          location: string;
          organizer_id: string | null;
          request_id: string;
          starts_at: string;
          status: Database['public']['Enums']['event_status'];
          title: string;
          updated_at: string;
          week_start: string;
        };
        SetofOptions: {
          from: '*';
          to: 'events';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      override_organizer: {
        Args: { p_user_id: string; p_week_id: string };
        Returns: {
          assigned_by: string | null;
          club_id: string;
          created_at: string;
          id: string;
          note: string | null;
          rotation_position: number | null;
          rotation_user_id: string | null;
          source: Database['public']['Enums']['assignment_source'];
          status: Database['public']['Enums']['assignment_status'];
          updated_at: string;
          user_id: string;
          week_id: string;
        };
        SetofOptions: {
          from: '*';
          to: 'organizer_assignments';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      preview_rotation: {
        Args: { p_club_id: string; p_count?: number };
        Returns: {
          assigned: boolean;
          user_id: string;
          week_start: string;
        }[];
      };
      propose_topic: {
        Args: { p_details?: string; p_event_id: string; p_title: string };
        Returns: {
          club_id: string;
          created_at: string;
          details: string;
          event_id: string;
          id: string;
          proposed_by: string | null;
          selected: boolean;
          title: string;
          updated_at: string;
        };
        SetofOptions: {
          from: '*';
          to: 'discussion_topics';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      request_organizer_replacement: {
        Args: { p_note?: string; p_week_id: string };
        Returns: {
          assigned_by: string | null;
          club_id: string;
          created_at: string;
          id: string;
          note: string | null;
          rotation_position: number | null;
          rotation_user_id: string | null;
          source: Database['public']['Enums']['assignment_source'];
          status: Database['public']['Enums']['assignment_status'];
          updated_at: string;
          user_id: string;
          week_id: string;
        };
        SetofOptions: {
          from: '*';
          to: 'organizer_assignments';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      revoke_invitation: { Args: { p_invitation_id: string }; Returns: undefined };
      rotation_pointer: { Args: { p_before: string; p_club_id: string }; Returns: number };
      run_club_jobs: { Args: { p_club_id: string; p_now: string }; Returns: Json };
      run_event_jobs: { Args: { p_club_id: string; p_now: string }; Returns: Json };
      run_scheduled_jobs: { Args: { p_now?: string }; Returns: Json };
      schedule_ts: { Args: { p_slot: Json; p_tz: string; p_week_start: string }; Returns: string };
      select_topic: { Args: { p_selected: boolean; p_topic_id: string }; Returns: undefined };
      set_rotation_order: { Args: { p_club_id: string; p_user_ids: string[] }; Returns: undefined };
      set_rsvp: {
        Args: { p_event_id: string; p_rsvp: Database['public']['Enums']['rsvp_state'] };
        Returns: undefined;
      };
      set_topic_vote: { Args: { p_topic_id: string; p_vote: boolean }; Returns: undefined };
      shares_club_with: { Args: { p_user_id: string }; Returns: boolean };
      submit_week: {
        Args: {
          p_days: Json;
          p_mood?: number;
          p_mood_comment?: string;
          p_mood_visible?: boolean;
          p_week_id: string;
        };
        Returns: undefined;
      };
      take_over_organizer: {
        Args: { p_week_id: string };
        Returns: {
          assigned_by: string | null;
          club_id: string;
          created_at: string;
          id: string;
          note: string | null;
          rotation_position: number | null;
          rotation_user_id: string | null;
          source: Database['public']['Enums']['assignment_source'];
          status: Database['public']['Enums']['assignment_status'];
          updated_at: string;
          user_id: string;
          week_id: string;
        };
        SetofOptions: {
          from: '*';
          to: 'organizer_assignments';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      update_event: {
        Args: {
          p_category: Database['public']['Enums']['event_category'];
          p_description: string;
          p_ends_at: string;
          p_event_id: string;
          p_external_url: string;
          p_host_id: string;
          p_location: string;
          p_starts_at: string;
          p_title: string;
        };
        Returns: {
          cancel_reason: string | null;
          cancelled_at: string | null;
          category: Database['public']['Enums']['event_category'];
          club_id: string;
          created_at: string;
          created_by: string | null;
          description: string;
          ends_at: string | null;
          external_url: string | null;
          host_id: string | null;
          id: string;
          location: string;
          organizer_id: string | null;
          request_id: string;
          starts_at: string;
          status: Database['public']['Enums']['event_status'];
          title: string;
          updated_at: string;
          week_start: string;
        };
        SetofOptions: {
          from: '*';
          to: 'events';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      validate_event_host: { Args: { p_club_id: string; p_host_id: string }; Returns: undefined };
      week_summary: { Args: { p_week_id: string }; Returns: Json };
    };
    Enums: {
      assignment_source: 'rotation' | 'override' | 'swap';
      assignment_status: 'assigned' | 'replacement_requested';
      availability_state: 'available' | 'maybe' | 'unavailable';
      event_category: 'weekly' | 'monthly_table' | 'trip' | 'other';
      event_status: 'scheduled' | 'cancelled';
      member_role: 'admin' | 'member';
      member_status: 'invited' | 'active' | 'paused' | 'former';
      rsvp_state: 'attending' | 'maybe' | 'not_attending';
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>;

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, 'public'>];

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema['Tables'] & DefaultSchema['Views'])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Views'])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Views'])[TableName] extends {
      Row: infer R;
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema['Tables'] & DefaultSchema['Views'])
    ? (DefaultSchema['Tables'] & DefaultSchema['Views'])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R;
      }
      ? R
      : never
    : never;

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    keyof DefaultSchema['Tables'] | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables']
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'][TableName] extends {
      Insert: infer I;
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema['Tables']
    ? DefaultSchema['Tables'][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I;
      }
      ? I
      : never
    : never;

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    keyof DefaultSchema['Tables'] | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables']
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'][TableName] extends {
      Update: infer U;
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema['Tables']
    ? DefaultSchema['Tables'][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U;
      }
      ? U
      : never
    : never;

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    keyof DefaultSchema['Enums'] | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions['schema']]['Enums']
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions['schema']]['Enums'][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema['Enums']
    ? DefaultSchema['Enums'][DefaultSchemaEnumNameOrOptions]
    : never;

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    keyof DefaultSchema['CompositeTypes'] | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions['schema']]['CompositeTypes']
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions['schema']]['CompositeTypes'][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema['CompositeTypes']
    ? DefaultSchema['CompositeTypes'][PublicCompositeTypeNameOrOptions]
    : never;

export const Constants = {
  public: {
    Enums: {
      assignment_source: ['rotation', 'override', 'swap'],
      assignment_status: ['assigned', 'replacement_requested'],
      availability_state: ['available', 'maybe', 'unavailable'],
      event_category: ['weekly', 'monthly_table', 'trip', 'other'],
      event_status: ['scheduled', 'cancelled'],
      member_role: ['admin', 'member'],
      member_status: ['invited', 'active', 'paused', 'former'],
      rsvp_state: ['attending', 'maybe', 'not_attending'],
    },
  },
} as const;
