export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type Database = {
  public: {
    Tables: {
      call_participants: {
        Row: {
          call_id: string;
          club_id: string;
          created_at: string;
          declined: boolean;
          heartbeat_at: string;
          joined_at: string;
          left_at: string | null;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          call_id: string;
          club_id: string;
          created_at?: string;
          declined?: boolean;
          heartbeat_at?: string;
          joined_at?: string;
          left_at?: string | null;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          call_id?: string;
          club_id?: string;
          created_at?: string;
          declined?: boolean;
          heartbeat_at?: string;
          joined_at?: string;
          left_at?: string | null;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'call_participants_call_id_fkey';
            columns: ['call_id'];
            isOneToOne: false;
            referencedRelation: 'calls';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'call_participants_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'call_participants_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      calls: {
        Row: {
          answered_at: string | null;
          channel_id: string;
          club_id: string;
          created_at: string;
          ended_at: string | null;
          id: string;
          started_by: string | null;
          updated_at: string;
          video: boolean;
        };
        ComputedFields: never;
        Insert: {
          answered_at?: string | null;
          channel_id: string;
          club_id: string;
          created_at?: string;
          ended_at?: string | null;
          id?: string;
          started_by?: string | null;
          updated_at?: string;
          video?: boolean;
        };
        Update: {
          answered_at?: string | null;
          channel_id?: string;
          club_id?: string;
          created_at?: string;
          ended_at?: string | null;
          id?: string;
          started_by?: string | null;
          updated_at?: string;
          video?: boolean;
        };
        Relationships: [
          {
            foreignKeyName: 'calls_channel_id_fkey';
            columns: ['channel_id'];
            isOneToOne: false;
            referencedRelation: 'chat_channels';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'calls_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'calls_started_by_fkey';
            columns: ['started_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      chat_channel_members: {
        Row: {
          channel_id: string;
          created_at: string;
          is_member: boolean;
          muted: boolean;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          channel_id: string;
          created_at?: string;
          is_member?: boolean;
          muted?: boolean;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          channel_id?: string;
          created_at?: string;
          is_member?: boolean;
          muted?: boolean;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'chat_channel_members_channel_id_fkey';
            columns: ['channel_id'];
            isOneToOne: false;
            referencedRelation: 'chat_channels';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'chat_channel_members_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      chat_channels: {
        Row: {
          clears_each_turn: boolean;
          club_id: string;
          created_at: string;
          created_by: string | null;
          description: string;
          direct_key: string | null;
          expires_at: string | null;
          expiry_warned: boolean;
          id: string;
          is_archived: boolean;
          kind: string;
          name: string;
          photo_path: string | null;
          position: number;
          slug: string;
          updated_at: string;
          visibility: string;
          wallpaper_path: string | null;
        };
        ComputedFields: never;
        Insert: {
          clears_each_turn?: boolean;
          club_id: string;
          created_at?: string;
          created_by?: string | null;
          description?: string;
          direct_key?: string | null;
          expires_at?: string | null;
          expiry_warned?: boolean;
          id?: string;
          is_archived?: boolean;
          kind?: string;
          name: string;
          photo_path?: string | null;
          position?: number;
          slug: string;
          updated_at?: string;
          visibility?: string;
          wallpaper_path?: string | null;
        };
        Update: {
          clears_each_turn?: boolean;
          club_id?: string;
          created_at?: string;
          created_by?: string | null;
          description?: string;
          direct_key?: string | null;
          expires_at?: string | null;
          expiry_warned?: boolean;
          id?: string;
          is_archived?: boolean;
          kind?: string;
          name?: string;
          photo_path?: string | null;
          position?: number;
          slug?: string;
          updated_at?: string;
          visibility?: string;
          wallpaper_path?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'chat_channels_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'chat_channels_created_by_fkey';
            columns: ['created_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      chat_gamble_bets: {
        Row: {
          choice: number;
          club_id: string;
          created_at: string;
          message_id: string;
          payout: number;
          stake: number;
          updated_at: string;
          user_id: string;
          won: boolean;
        };
        ComputedFields: never;
        Insert: {
          choice: number;
          club_id: string;
          created_at?: string;
          message_id: string;
          payout: number;
          stake: number;
          updated_at?: string;
          user_id: string;
          won: boolean;
        };
        Update: {
          choice?: number;
          club_id?: string;
          created_at?: string;
          message_id?: string;
          payout?: number;
          stake?: number;
          updated_at?: string;
          user_id?: string;
          won?: boolean;
        };
        Relationships: [
          {
            foreignKeyName: 'chat_gamble_bets_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'chat_gamble_bets_message_id_fkey';
            columns: ['message_id'];
            isOneToOne: false;
            referencedRelation: 'chat_gambles';
            referencedColumns: ['message_id'];
          },
          {
            foreignKeyName: 'chat_gamble_bets_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      chat_gamble_opens: {
        Row: {
          club_id: string;
          created_at: string;
          message_id: string;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          club_id: string;
          created_at?: string;
          message_id: string;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          club_id?: string;
          created_at?: string;
          message_id?: string;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'chat_gamble_opens_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'chat_gamble_opens_message_id_fkey';
            columns: ['message_id'];
            isOneToOne: false;
            referencedRelation: 'chat_messages';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'chat_gamble_opens_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      chat_gambles: {
        Row: {
          channel_id: string;
          club_id: string;
          correct: number;
          created_at: string;
          created_by: string | null;
          message_id: string;
          option_a: string;
          option_b: string;
          question: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          channel_id: string;
          club_id: string;
          correct: number;
          created_at?: string;
          created_by?: string | null;
          message_id: string;
          option_a: string;
          option_b: string;
          question: string;
          updated_at?: string;
        };
        Update: {
          channel_id?: string;
          club_id?: string;
          correct?: number;
          created_at?: string;
          created_by?: string | null;
          message_id?: string;
          option_a?: string;
          option_b?: string;
          question?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'chat_gambles_channel_id_fkey';
            columns: ['channel_id'];
            isOneToOne: false;
            referencedRelation: 'chat_channels';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'chat_gambles_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'chat_gambles_created_by_fkey';
            columns: ['created_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'chat_gambles_message_id_fkey';
            columns: ['message_id'];
            isOneToOne: true;
            referencedRelation: 'chat_messages';
            referencedColumns: ['id'];
          },
        ];
      };
      chat_hidden_views: {
        Row: {
          created_at: string;
          message_id: string;
          opened_at: string;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          message_id: string;
          opened_at?: string;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          created_at?: string;
          message_id?: string;
          opened_at?: string;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'chat_hidden_views_message_id_fkey';
            columns: ['message_id'];
            isOneToOne: false;
            referencedRelation: 'chat_messages';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'chat_hidden_views_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      chat_message_edits: {
        Row: {
          body: string;
          channel_id: string;
          club_id: string;
          created_at: string;
          edited_at: string;
          editor_id: string | null;
          id: string;
          message_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          body: string;
          channel_id: string;
          club_id: string;
          created_at?: string;
          edited_at?: string;
          editor_id?: string | null;
          id?: string;
          message_id: string;
          updated_at?: string;
        };
        Update: {
          body?: string;
          channel_id?: string;
          club_id?: string;
          created_at?: string;
          edited_at?: string;
          editor_id?: string | null;
          id?: string;
          message_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'chat_message_edits_channel_id_fkey';
            columns: ['channel_id'];
            isOneToOne: false;
            referencedRelation: 'chat_channels';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'chat_message_edits_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'chat_message_edits_editor_id_fkey';
            columns: ['editor_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'chat_message_edits_message_id_fkey';
            columns: ['message_id'];
            isOneToOne: false;
            referencedRelation: 'chat_messages';
            referencedColumns: ['id'];
          },
        ];
      };
      chat_messages: {
        Row: {
          body: string;
          channel_id: string;
          client_id: string | null;
          club_id: string;
          created_at: string;
          deleted_at: string | null;
          edited_at: string | null;
          emoji_size: number | null;
          expires_at: string | null;
          forwarded: boolean;
          gift: boolean;
          id: string;
          kind: string;
          live_until: string | null;
          location: Json | null;
          mentions: string[];
          opened_by: string[];
          payload: NonNullable<Json>;
          photos: NonNullable<Json>;
          pinned_at: string | null;
          pinned_by: string | null;
          reply_to: string | null;
          sender_id: string | null;
          updated_at: string;
          view_once: boolean;
          message_preview: string | null;
        };
        ComputedFields: 'message_preview';
        Insert: {
          body: string;
          channel_id: string;
          client_id?: string | null;
          club_id: string;
          created_at?: string;
          deleted_at?: string | null;
          edited_at?: string | null;
          emoji_size?: number | null;
          expires_at?: string | null;
          forwarded?: boolean;
          gift?: boolean;
          id?: string;
          kind?: string;
          live_until?: string | null;
          location?: Json | null;
          mentions?: string[];
          opened_by?: string[];
          payload?: NonNullable<Json>;
          photos?: NonNullable<Json>;
          pinned_at?: string | null;
          pinned_by?: string | null;
          reply_to?: string | null;
          sender_id?: string | null;
          updated_at?: string;
          view_once?: boolean;
        };
        Update: {
          body?: string;
          channel_id?: string;
          client_id?: string | null;
          club_id?: string;
          created_at?: string;
          deleted_at?: string | null;
          edited_at?: string | null;
          emoji_size?: number | null;
          expires_at?: string | null;
          forwarded?: boolean;
          gift?: boolean;
          id?: string;
          kind?: string;
          live_until?: string | null;
          location?: Json | null;
          mentions?: string[];
          opened_by?: string[];
          payload?: NonNullable<Json>;
          photos?: NonNullable<Json>;
          pinned_at?: string | null;
          pinned_by?: string | null;
          reply_to?: string | null;
          sender_id?: string | null;
          updated_at?: string;
          view_once?: boolean;
        };
        Relationships: [
          {
            foreignKeyName: 'chat_messages_channel_id_fkey';
            columns: ['channel_id'];
            isOneToOne: false;
            referencedRelation: 'chat_channels';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'chat_messages_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'chat_messages_reply_to_fkey';
            columns: ['reply_to'];
            isOneToOne: false;
            referencedRelation: 'chat_messages';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'chat_messages_sender_id_fkey';
            columns: ['sender_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      chat_reactions: {
        Row: {
          channel_id: string;
          club_id: string;
          created_at: string;
          emoji: string | null;
          message_id: string;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          channel_id: string;
          club_id: string;
          created_at?: string;
          emoji?: string | null;
          message_id: string;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          channel_id?: string;
          club_id?: string;
          created_at?: string;
          emoji?: string | null;
          message_id?: string;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'chat_reactions_channel_id_fkey';
            columns: ['channel_id'];
            isOneToOne: false;
            referencedRelation: 'chat_channels';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'chat_reactions_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'chat_reactions_message_id_fkey';
            columns: ['message_id'];
            isOneToOne: false;
            referencedRelation: 'chat_messages';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'chat_reactions_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      chat_read_states: {
        Row: {
          channel_id: string;
          created_at: string;
          last_read_at: string;
          marked_unread: boolean;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          channel_id: string;
          created_at?: string;
          last_read_at?: string;
          marked_unread?: boolean;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          channel_id?: string;
          created_at?: string;
          last_read_at?: string;
          marked_unread?: boolean;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'chat_read_states_channel_id_fkey';
            columns: ['channel_id'];
            isOneToOne: false;
            referencedRelation: 'chat_channels';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'chat_read_states_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      chat_scheduled_messages: {
        Row: {
          body: string;
          channel_id: string;
          club_id: string;
          created_at: string;
          error: string | null;
          id: string;
          mentions: string[];
          message_id: string | null;
          send_at: string;
          status: string;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          body: string;
          channel_id: string;
          club_id: string;
          created_at?: string;
          error?: string | null;
          id?: string;
          mentions?: string[];
          message_id?: string | null;
          send_at: string;
          status?: string;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          body?: string;
          channel_id?: string;
          club_id?: string;
          created_at?: string;
          error?: string | null;
          id?: string;
          mentions?: string[];
          message_id?: string | null;
          send_at?: string;
          status?: string;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'chat_scheduled_messages_channel_id_fkey';
            columns: ['channel_id'];
            isOneToOne: false;
            referencedRelation: 'chat_channels';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'chat_scheduled_messages_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'chat_scheduled_messages_message_id_fkey';
            columns: ['message_id'];
            isOneToOne: false;
            referencedRelation: 'chat_messages';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'chat_scheduled_messages_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      chat_viewers: {
        Row: {
          channel_id: string;
          created_at: string;
          updated_at: string;
          user_id: string;
          viewed_at: string;
        };
        ComputedFields: never;
        Insert: {
          channel_id: string;
          created_at?: string;
          updated_at?: string;
          user_id: string;
          viewed_at?: string;
        };
        Update: {
          channel_id?: string;
          created_at?: string;
          updated_at?: string;
          user_id?: string;
          viewed_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'chat_viewers_channel_id_fkey';
            columns: ['channel_id'];
            isOneToOne: false;
            referencedRelation: 'chat_channels';
            referencedColumns: ['id'];
          },
        ];
      };
      chat_voice_plays: {
        Row: {
          channel_id: string;
          club_id: string;
          created_at: string;
          message_id: string;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          channel_id: string;
          club_id: string;
          created_at?: string;
          message_id: string;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          channel_id?: string;
          club_id?: string;
          created_at?: string;
          message_id?: string;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'chat_voice_plays_channel_id_fkey';
            columns: ['channel_id'];
            isOneToOne: false;
            referencedRelation: 'chat_channels';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'chat_voice_plays_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'chat_voice_plays_message_id_fkey';
            columns: ['message_id'];
            isOneToOne: false;
            referencedRelation: 'chat_messages';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'chat_voice_plays_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      club_activity: {
        Row: {
          actor_id: string;
          club_id: string;
          created_at: string;
          detail: string | null;
          emoji: string | null;
          id: string;
          kind: string;
          score: number | null;
          target_id: string | null;
          updated_at: string;
          week_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          actor_id: string;
          club_id: string;
          created_at?: string;
          detail?: string | null;
          emoji?: string | null;
          id?: string;
          kind: string;
          score?: number | null;
          target_id?: string | null;
          updated_at?: string;
          week_id?: string | null;
        };
        Update: {
          actor_id?: string;
          club_id?: string;
          created_at?: string;
          detail?: string | null;
          emoji?: string | null;
          id?: string;
          kind?: string;
          score?: number | null;
          target_id?: string | null;
          updated_at?: string;
          week_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'club_activity_actor_id_fkey';
            columns: ['actor_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'club_activity_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'club_activity_target_id_fkey';
            columns: ['target_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'club_activity_week_id_fkey';
            columns: ['week_id'];
            isOneToOne: false;
            referencedRelation: 'weeks';
            referencedColumns: ['id'];
          },
        ];
      };
      club_emoji: {
        Row: {
          animated: boolean;
          club_id: string;
          created_at: string;
          created_by: string | null;
          id: string;
          name: string;
          path: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          animated?: boolean;
          club_id: string;
          created_at?: string;
          created_by?: string | null;
          id?: string;
          name: string;
          path: string;
          updated_at?: string;
        };
        Update: {
          animated?: boolean;
          club_id?: string;
          created_at?: string;
          created_by?: string | null;
          id?: string;
          name?: string;
          path?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'club_emoji_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'club_emoji_created_by_fkey';
            columns: ['created_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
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
          scores_since: string;
          turn_length: number;
          turn_unit: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          club_id: string;
          created_at?: string;
          schedule?: NonNullable<Json>;
          scores_since?: string;
          turn_length?: number;
          turn_unit?: string;
          updated_at?: string;
        };
        Update: {
          club_id?: string;
          created_at?: string;
          schedule?: NonNullable<Json>;
          scores_since?: string;
          turn_length?: number;
          turn_unit?: string;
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
      event_checkins: {
        Row: {
          club_id: string;
          created_at: string;
          event_id: string;
          source: string;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          club_id: string;
          created_at?: string;
          event_id: string;
          source?: string;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          club_id?: string;
          created_at?: string;
          event_id?: string;
          source?: string;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'event_checkins_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'event_checkins_event_id_fkey';
            columns: ['event_id'];
            isOneToOne: false;
            referencedRelation: 'events';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'event_checkins_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      event_expense_shares: {
        Row: {
          amount_cents: number;
          club_id: string;
          created_at: string;
          event_id: string;
          expense_id: string;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          amount_cents: number;
          club_id: string;
          created_at?: string;
          event_id: string;
          expense_id: string;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          amount_cents?: number;
          club_id?: string;
          created_at?: string;
          event_id?: string;
          expense_id?: string;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'event_expense_shares_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'event_expense_shares_event_id_fkey';
            columns: ['event_id'];
            isOneToOne: false;
            referencedRelation: 'events';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'event_expense_shares_expense_id_fkey';
            columns: ['expense_id'];
            isOneToOne: false;
            referencedRelation: 'event_expenses';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'event_expense_shares_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      event_expenses: {
        Row: {
          amount_cents: number;
          club_id: string;
          created_at: string;
          created_by: string | null;
          event_id: string;
          id: string;
          paid_by: string;
          title: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          amount_cents: number;
          club_id: string;
          created_at?: string;
          created_by?: string | null;
          event_id: string;
          id?: string;
          paid_by: string;
          title: string;
          updated_at?: string;
        };
        Update: {
          amount_cents?: number;
          club_id?: string;
          created_at?: string;
          created_by?: string | null;
          event_id?: string;
          id?: string;
          paid_by?: string;
          title?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'event_expenses_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'event_expenses_created_by_fkey';
            columns: ['created_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'event_expenses_event_id_fkey';
            columns: ['event_id'];
            isOneToOne: false;
            referencedRelation: 'events';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'event_expenses_paid_by_fkey';
            columns: ['paid_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      event_photos: {
        Row: {
          club_id: string;
          created_at: string;
          event_id: string;
          h: number | null;
          id: string;
          path: string;
          updated_at: string;
          user_id: string;
          w: number | null;
        };
        ComputedFields: never;
        Insert: {
          club_id: string;
          created_at?: string;
          event_id: string;
          h?: number | null;
          id?: string;
          path: string;
          updated_at?: string;
          user_id: string;
          w?: number | null;
        };
        Update: {
          club_id?: string;
          created_at?: string;
          event_id?: string;
          h?: number | null;
          id?: string;
          path?: string;
          updated_at?: string;
          user_id?: string;
          w?: number | null;
        };
        Relationships: [
          {
            foreignKeyName: 'event_photos_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'event_photos_event_id_fkey';
            columns: ['event_id'];
            isOneToOne: false;
            referencedRelation: 'events';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'event_photos_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      event_settlements: {
        Row: {
          amount_cents: number;
          club_id: string;
          created_at: string;
          created_by: string | null;
          event_id: string;
          from_user: string;
          id: string;
          to_user: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          amount_cents: number;
          club_id: string;
          created_at?: string;
          created_by?: string | null;
          event_id: string;
          from_user: string;
          id?: string;
          to_user: string;
          updated_at?: string;
        };
        Update: {
          amount_cents?: number;
          club_id?: string;
          created_at?: string;
          created_by?: string | null;
          event_id?: string;
          from_user?: string;
          id?: string;
          to_user?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'event_settlements_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'event_settlements_created_by_fkey';
            columns: ['created_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'event_settlements_event_id_fkey';
            columns: ['event_id'];
            isOneToOne: false;
            referencedRelation: 'events';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'event_settlements_from_user_fkey';
            columns: ['from_user'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'event_settlements_to_user_fkey';
            columns: ['to_user'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      events: {
        Row: {
          attendance_confirmed_at: string | null;
          attendance_settled_at: string | null;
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
          lat: number | null;
          lng: number | null;
          location: string;
          organizer_id: string | null;
          pinned: boolean;
          request_id: string;
          starts_at: string;
          status: Database['public']['Enums']['event_status'];
          title: string;
          updated_at: string;
          week_start: string;
          attendance_lock_at: string | null;
          can_manage_event: boolean | null;
          event_audience: string[] | null;
          event_end: string | null;
          format_event_when: string | null;
        };
        ComputedFields:
          | 'attendance_lock_at'
          | 'can_manage_event'
          | 'event_audience'
          | 'event_end'
          | 'format_event_when';
        Insert: {
          attendance_confirmed_at?: string | null;
          attendance_settled_at?: string | null;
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
          lat?: number | null;
          lng?: number | null;
          location?: string;
          organizer_id?: string | null;
          pinned?: boolean;
          request_id: string;
          starts_at: string;
          status?: Database['public']['Enums']['event_status'];
          title: string;
          updated_at?: string;
          week_start: string;
        };
        Update: {
          attendance_confirmed_at?: string | null;
          attendance_settled_at?: string | null;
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
          lat?: number | null;
          lng?: number | null;
          location?: string;
          organizer_id?: string | null;
          pinned?: boolean;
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
      fund_entries: {
        Row: {
          amount_cents: number;
          club_id: string;
          confirmed_at: string | null;
          confirmed_by: string | null;
          created_at: string;
          created_by: string | null;
          id: string;
          kind: string;
          note: string | null;
          period: string | null;
          receipt_path: string | null;
          status: string;
          updated_at: string;
          user_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          amount_cents: number;
          club_id: string;
          confirmed_at?: string | null;
          confirmed_by?: string | null;
          created_at?: string;
          created_by?: string | null;
          id?: string;
          kind: string;
          note?: string | null;
          period?: string | null;
          receipt_path?: string | null;
          status?: string;
          updated_at?: string;
          user_id?: string | null;
        };
        Update: {
          amount_cents?: number;
          club_id?: string;
          confirmed_at?: string | null;
          confirmed_by?: string | null;
          created_at?: string;
          created_by?: string | null;
          id?: string;
          kind?: string;
          note?: string | null;
          period?: string | null;
          receipt_path?: string | null;
          status?: string;
          updated_at?: string;
          user_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'fund_entries_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'fund_entries_confirmed_by_fkey';
            columns: ['confirmed_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'fund_entries_created_by_fkey';
            columns: ['created_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'fund_entries_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      fund_members: {
        Row: {
          adjustment_cents: number;
          club_id: string;
          created_at: string;
          link_opened_at: string | null;
          starter_fee_cents: number | null;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          adjustment_cents?: number;
          club_id: string;
          created_at?: string;
          link_opened_at?: string | null;
          starter_fee_cents?: number | null;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          adjustment_cents?: number;
          club_id?: string;
          created_at?: string;
          link_opened_at?: string | null;
          starter_fee_cents?: number | null;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'fund_members_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
        ];
      };
      fund_settings: {
        Row: {
          club_id: string;
          created_at: string;
          iban: string | null;
          monthly_cents: number | null;
          pay_link: string | null;
          recipient: string | null;
          rules: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          club_id: string;
          created_at?: string;
          iban?: string | null;
          monthly_cents?: number | null;
          pay_link?: string | null;
          recipient?: string | null;
          rules?: string | null;
          updated_at?: string;
        };
        Update: {
          club_id?: string;
          created_at?: string;
          iban?: string | null;
          monthly_cents?: number | null;
          pay_link?: string | null;
          recipient?: string | null;
          rules?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'fund_settings_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: true;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
        ];
      };
      gift_photo_members: {
        Row: {
          club_id: string;
          created_at: string;
          created_by: string | null;
          gamble_count: number;
          gamble_every: number | null;
          gamble_option_a: string | null;
          gamble_option_b: string | null;
          gamble_question: string | null;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          club_id: string;
          created_at?: string;
          created_by?: string | null;
          gamble_count?: number;
          gamble_every?: number | null;
          gamble_option_a?: string | null;
          gamble_option_b?: string | null;
          gamble_question?: string | null;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          club_id?: string;
          created_at?: string;
          created_by?: string | null;
          gamble_count?: number;
          gamble_every?: number | null;
          gamble_option_a?: string | null;
          gamble_option_b?: string | null;
          gamble_question?: string | null;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'gift_photo_members_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'gift_photo_members_created_by_fkey';
            columns: ['created_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'gift_photo_members_user_id_fkey';
            columns: ['user_id'];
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
      member_titles: {
        Row: {
          club_id: string;
          created_at: string;
          detail: string;
          emoji: string;
          name: string;
          since: string;
          title: string;
          updated_at: string;
          user_id: string;
          value: number;
        };
        ComputedFields: never;
        Insert: {
          club_id: string;
          created_at?: string;
          detail: string;
          emoji: string;
          name: string;
          since?: string;
          title: string;
          updated_at?: string;
          user_id: string;
          value: number;
        };
        Update: {
          club_id?: string;
          created_at?: string;
          detail?: string;
          emoji?: string;
          name?: string;
          since?: string;
          title?: string;
          updated_at?: string;
          user_id?: string;
          value?: number;
        };
        Relationships: [
          {
            foreignKeyName: 'member_titles_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'member_titles_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      mood_comment_likes: {
        Row: {
          author_id: string;
          created_at: string;
          emoji: string;
          updated_at: string;
          user_id: string;
          week_id: string;
        };
        ComputedFields: never;
        Insert: {
          author_id: string;
          created_at?: string;
          emoji?: string;
          updated_at?: string;
          user_id: string;
          week_id: string;
        };
        Update: {
          author_id?: string;
          created_at?: string;
          emoji?: string;
          updated_at?: string;
          user_id?: string;
          week_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'mood_comment_likes_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'mood_comment_likes_week_id_author_id_fkey';
            columns: ['week_id', 'author_id'];
            isOneToOne: false;
            referencedRelation: 'weekly_moods';
            referencedColumns: ['week_id', 'user_id'];
          },
        ];
      };
      mood_replies: {
        Row: {
          author_id: string;
          body: string;
          created_at: string;
          id: string;
          updated_at: string;
          user_id: string;
          week_id: string;
        };
        ComputedFields: never;
        Insert: {
          author_id: string;
          body: string;
          created_at?: string;
          id?: string;
          updated_at?: string;
          user_id: string;
          week_id: string;
        };
        Update: {
          author_id?: string;
          body?: string;
          created_at?: string;
          id?: string;
          updated_at?: string;
          user_id?: string;
          week_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'mood_replies_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'mood_replies_week_id_author_id_fkey';
            columns: ['week_id', 'author_id'];
            isOneToOne: false;
            referencedRelation: 'weekly_moods';
            referencedColumns: ['week_id', 'user_id'];
          },
        ];
      };
      notification_deliveries: {
        Row: {
          attempts: number;
          body: string;
          chat_message_id: string | null;
          club_id: string;
          collapse_key: string | null;
          created_at: string;
          group_count: number | null;
          group_label: string | null;
          id: string;
          last_error: string | null;
          next_attempt_at: string;
          notification_id: string | null;
          reached_at: string | null;
          sent_at: string | null;
          status: string;
          title: string;
          updated_at: string;
          url: string | null;
          user_id: string;
          push_actions_for: Json | null;
        };
        ComputedFields: 'push_actions_for';
        Insert: {
          attempts?: number;
          body?: string;
          chat_message_id?: string | null;
          club_id: string;
          collapse_key?: string | null;
          created_at?: string;
          group_count?: number | null;
          group_label?: string | null;
          id?: string;
          last_error?: string | null;
          next_attempt_at?: string;
          notification_id?: string | null;
          reached_at?: string | null;
          sent_at?: string | null;
          status?: string;
          title: string;
          updated_at?: string;
          url?: string | null;
          user_id: string;
        };
        Update: {
          attempts?: number;
          body?: string;
          chat_message_id?: string | null;
          club_id?: string;
          collapse_key?: string | null;
          created_at?: string;
          group_count?: number | null;
          group_label?: string | null;
          id?: string;
          last_error?: string | null;
          next_attempt_at?: string;
          notification_id?: string | null;
          reached_at?: string | null;
          sent_at?: string | null;
          status?: string;
          title?: string;
          updated_at?: string;
          url?: string | null;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'notification_deliveries_chat_message_id_fkey';
            columns: ['chat_message_id'];
            isOneToOne: false;
            referencedRelation: 'chat_messages';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'notification_deliveries_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'notification_deliveries_notification_id_fkey';
            columns: ['notification_id'];
            isOneToOne: false;
            referencedRelation: 'notifications';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'notification_deliveries_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      notification_preferences: {
        Row: {
          category: string;
          created_at: string;
          in_app: boolean;
          push: boolean;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          category: string;
          created_at?: string;
          in_app?: boolean;
          push?: boolean;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          category?: string;
          created_at?: string;
          in_app?: boolean;
          push?: boolean;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'notification_preferences_user_id_fkey';
            columns: ['user_id'];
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
          ends_on: string;
          id: string;
          kept_turn: boolean;
          note: string | null;
          rotation_position: number | null;
          rotation_user_id: string | null;
          skipped_by: string | null;
          source: Database['public']['Enums']['assignment_source'];
          starts_on: string;
          status: Database['public']['Enums']['assignment_status'];
          swap_settled: boolean;
          unit: string;
          updated_at: string;
          user_id: string;
          week_id: string;
        };
        ComputedFields: never;
        Insert: {
          assigned_by?: string | null;
          club_id: string;
          created_at?: string;
          ends_on: string;
          id?: string;
          kept_turn?: boolean;
          note?: string | null;
          rotation_position?: number | null;
          rotation_user_id?: string | null;
          skipped_by?: string | null;
          source: Database['public']['Enums']['assignment_source'];
          starts_on: string;
          status?: Database['public']['Enums']['assignment_status'];
          swap_settled?: boolean;
          unit?: string;
          updated_at?: string;
          user_id: string;
          week_id: string;
        };
        Update: {
          assigned_by?: string | null;
          club_id?: string;
          created_at?: string;
          ends_on?: string;
          id?: string;
          kept_turn?: boolean;
          note?: string | null;
          rotation_position?: number | null;
          rotation_user_id?: string | null;
          skipped_by?: string | null;
          source?: Database['public']['Enums']['assignment_source'];
          starts_on?: string;
          status?: Database['public']['Enums']['assignment_status'];
          swap_settled?: boolean;
          unit?: string;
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
            foreignKeyName: 'organizer_assignments_skipped_by_fkey';
            columns: ['skipped_by'];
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
            isOneToOne: false;
            referencedRelation: 'weeks';
            referencedColumns: ['id'];
          },
        ];
      };
      organizer_offers: {
        Row: {
          assignment_id: string;
          club_id: string;
          created_at: string;
          id: string;
          responded_at: string | null;
          status: string;
          updated_at: string;
          user_id: string;
          week_id: string;
        };
        ComputedFields: never;
        Insert: {
          assignment_id: string;
          club_id: string;
          created_at?: string;
          id?: string;
          responded_at?: string | null;
          status?: string;
          updated_at?: string;
          user_id: string;
          week_id: string;
        };
        Update: {
          assignment_id?: string;
          club_id?: string;
          created_at?: string;
          id?: string;
          responded_at?: string | null;
          status?: string;
          updated_at?: string;
          user_id?: string;
          week_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'organizer_offers_assignment_id_fkey';
            columns: ['assignment_id'];
            isOneToOne: false;
            referencedRelation: 'organizer_assignments';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'organizer_offers_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'organizer_offers_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'organizer_offers_week_id_fkey';
            columns: ['week_id'];
            isOneToOne: false;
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
      organizer_volunteers: {
        Row: {
          assignment_id: string;
          club_id: string;
          created_at: string;
          id: string;
          message_id: string | null;
          organizer_id: string | null;
          responded_at: string | null;
          status: string;
          updated_at: string;
          user_id: string;
          week_id: string;
          volunteer_message_status: undefined | null;
        };
        ComputedFields: 'volunteer_message_status';
        Insert: {
          assignment_id: string;
          club_id: string;
          created_at?: string;
          id?: string;
          message_id?: string | null;
          organizer_id?: string | null;
          responded_at?: string | null;
          status?: string;
          updated_at?: string;
          user_id: string;
          week_id: string;
        };
        Update: {
          assignment_id?: string;
          club_id?: string;
          created_at?: string;
          id?: string;
          message_id?: string | null;
          organizer_id?: string | null;
          responded_at?: string | null;
          status?: string;
          updated_at?: string;
          user_id?: string;
          week_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'organizer_volunteers_assignment_id_fkey';
            columns: ['assignment_id'];
            isOneToOne: false;
            referencedRelation: 'organizer_assignments';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'organizer_volunteers_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'organizer_volunteers_message_id_fkey';
            columns: ['message_id'];
            isOneToOne: false;
            referencedRelation: 'chat_messages';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'organizer_volunteers_organizer_id_fkey';
            columns: ['organizer_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'organizer_volunteers_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'organizer_volunteers_week_id_fkey';
            columns: ['week_id'];
            isOneToOne: false;
            referencedRelation: 'weeks';
            referencedColumns: ['id'];
          },
        ];
      };
      out_responses: {
        Row: {
          answer: string;
          created_at: string;
          status_id: string;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          answer: string;
          created_at?: string;
          status_id: string;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          answer?: string;
          created_at?: string;
          status_id?: string;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'out_responses_status_id_fkey';
            columns: ['status_id'];
            isOneToOne: false;
            referencedRelation: 'out_statuses';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'out_responses_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      out_statuses: {
        Row: {
          chat_message_id: string | null;
          club_id: string;
          created_at: string;
          ended_at: string | null;
          hype: number | null;
          hype_emoji: string | null;
          id: string;
          mode: string;
          note: string;
          photo: Json | null;
          pushed: boolean;
          tipsy: number | null;
          tipsy_emoji: string | null;
          until: string;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          chat_message_id?: string | null;
          club_id: string;
          created_at?: string;
          ended_at?: string | null;
          hype?: number | null;
          hype_emoji?: string | null;
          id?: string;
          mode: string;
          note?: string;
          photo?: Json | null;
          pushed?: boolean;
          tipsy?: number | null;
          tipsy_emoji?: string | null;
          until: string;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          chat_message_id?: string | null;
          club_id?: string;
          created_at?: string;
          ended_at?: string | null;
          hype?: number | null;
          hype_emoji?: string | null;
          id?: string;
          mode?: string;
          note?: string;
          photo?: Json | null;
          pushed?: boolean;
          tipsy?: number | null;
          tipsy_emoji?: string | null;
          until?: string;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'out_statuses_chat_message_id_fkey';
            columns: ['chat_message_id'];
            isOneToOne: false;
            referencedRelation: 'chat_messages';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'out_statuses_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'out_statuses_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      points_ledger: {
        Row: {
          assignment_id: string | null;
          club_id: string;
          created_at: string;
          created_by: string | null;
          delta: number;
          event_id: string | null;
          id: string;
          kind: string;
          points: number | null;
          reason: string;
          source: string;
          updated_at: string;
          user_id: string;
          week_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          assignment_id?: string | null;
          club_id: string;
          created_at?: string;
          created_by?: string | null;
          delta: number;
          event_id?: string | null;
          id?: string;
          kind: string;
          points?: number | null;
          reason?: string;
          source: string;
          updated_at?: string;
          user_id: string;
          week_id?: string | null;
        };
        Update: {
          assignment_id?: string | null;
          club_id?: string;
          created_at?: string;
          created_by?: string | null;
          delta?: number;
          event_id?: string | null;
          id?: string;
          kind?: string;
          points?: number | null;
          reason?: string;
          source?: string;
          updated_at?: string;
          user_id?: string;
          week_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'points_ledger_assignment_id_fkey';
            columns: ['assignment_id'];
            isOneToOne: false;
            referencedRelation: 'organizer_assignments';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'points_ledger_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'points_ledger_created_by_fkey';
            columns: ['created_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'points_ledger_event_id_fkey';
            columns: ['event_id'];
            isOneToOne: false;
            referencedRelation: 'events';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'points_ledger_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'points_ledger_week_id_fkey';
            columns: ['week_id'];
            isOneToOne: false;
            referencedRelation: 'weeks';
            referencedColumns: ['id'];
          },
        ];
      };
      poll_options: {
        Row: {
          club_id: string;
          created_at: string;
          created_by: string | null;
          id: string;
          label: string;
          poll_id: string;
          position: number;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          club_id: string;
          created_at?: string;
          created_by?: string | null;
          id?: string;
          label: string;
          poll_id: string;
          position: number;
          updated_at?: string;
        };
        Update: {
          club_id?: string;
          created_at?: string;
          created_by?: string | null;
          id?: string;
          label?: string;
          poll_id?: string;
          position?: number;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'poll_options_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'poll_options_created_by_fkey';
            columns: ['created_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'poll_options_poll_id_fkey';
            columns: ['poll_id'];
            isOneToOne: false;
            referencedRelation: 'polls';
            referencedColumns: ['id'];
          },
        ];
      };
      poll_votes: {
        Row: {
          club_id: string;
          created_at: string;
          option_id: string;
          poll_id: string;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          club_id: string;
          created_at?: string;
          option_id: string;
          poll_id: string;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          club_id?: string;
          created_at?: string;
          option_id?: string;
          poll_id?: string;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'poll_votes_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'poll_votes_option_id_fkey';
            columns: ['option_id'];
            isOneToOne: false;
            referencedRelation: 'poll_options';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'poll_votes_poll_id_fkey';
            columns: ['poll_id'];
            isOneToOne: false;
            referencedRelation: 'polls';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'poll_votes_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      polls: {
        Row: {
          channel_id: string | null;
          closes_at: string | null;
          club_id: string;
          created_at: string;
          created_by: string | null;
          event_id: string | null;
          id: string;
          question: string;
          request_id: string;
          resolved_at: string | null;
          resolved_by: string | null;
          updated_at: string;
          check_poll_writable: undefined | null;
          poll_is_open: boolean | null;
        };
        ComputedFields: 'check_poll_writable' | 'poll_is_open';
        Insert: {
          channel_id?: string | null;
          closes_at?: string | null;
          club_id: string;
          created_at?: string;
          created_by?: string | null;
          event_id?: string | null;
          id?: string;
          question: string;
          request_id: string;
          resolved_at?: string | null;
          resolved_by?: string | null;
          updated_at?: string;
        };
        Update: {
          channel_id?: string | null;
          closes_at?: string | null;
          club_id?: string;
          created_at?: string;
          created_by?: string | null;
          event_id?: string | null;
          id?: string;
          question?: string;
          request_id?: string;
          resolved_at?: string | null;
          resolved_by?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'polls_channel_id_fkey';
            columns: ['channel_id'];
            isOneToOne: false;
            referencedRelation: 'chat_channels';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'polls_club_id_fkey';
            columns: ['club_id'];
            isOneToOne: false;
            referencedRelation: 'clubs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'polls_created_by_fkey';
            columns: ['created_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'polls_event_id_fkey';
            columns: ['event_id'];
            isOneToOne: false;
            referencedRelation: 'events';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'polls_resolved_by_fkey';
            columns: ['resolved_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      profile_photo_comment_likes: {
        Row: {
          comment_id: string;
          created_at: string;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          comment_id: string;
          created_at?: string;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          comment_id?: string;
          created_at?: string;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'profile_photo_comment_likes_comment_id_fkey';
            columns: ['comment_id'];
            isOneToOne: false;
            referencedRelation: 'profile_photo_comments';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'profile_photo_comment_likes_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      profile_photo_comments: {
        Row: {
          body: string;
          created_at: string;
          id: string;
          owner_id: string;
          photo_key: string;
          reply_to: string | null;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          body: string;
          created_at?: string;
          id?: string;
          owner_id: string;
          photo_key: string;
          reply_to?: string | null;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          body?: string;
          created_at?: string;
          id?: string;
          owner_id?: string;
          photo_key?: string;
          reply_to?: string | null;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'profile_photo_comments_owner_id_fkey';
            columns: ['owner_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'profile_photo_comments_reply_to_fkey';
            columns: ['reply_to'];
            isOneToOne: false;
            referencedRelation: 'profile_photo_comments';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'profile_photo_comments_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      profile_photo_reactions: {
        Row: {
          created_at: string;
          emoji: string;
          owner_id: string;
          photo_key: string;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          emoji: string;
          owner_id: string;
          photo_key: string;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          created_at?: string;
          emoji?: string;
          owner_id?: string;
          photo_key?: string;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'profile_photo_likes_owner_id_fkey';
            columns: ['owner_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'profile_photo_likes_user_id_fkey';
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
          last_seen_at: string | null;
          nickname: string | null;
          reachable_at: string | null;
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
          last_seen_at?: string | null;
          nickname?: string | null;
          reachable_at?: string | null;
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
          last_seen_at?: string | null;
          nickname?: string | null;
          reachable_at?: string | null;
          theme?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      push_action_tokens: {
        Row: {
          action: string;
          created_at: string;
          expires_at: string;
          target_id: string;
          token_hash: string;
          updated_at: string;
          used_at: string | null;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          action: string;
          created_at?: string;
          expires_at?: string;
          target_id: string;
          token_hash: string;
          updated_at?: string;
          used_at?: string | null;
          user_id: string;
        };
        Update: {
          action?: string;
          created_at?: string;
          expires_at?: string;
          target_id?: string;
          token_hash?: string;
          updated_at?: string;
          used_at?: string | null;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'push_action_tokens_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      push_settings: {
        Row: {
          created_at: string;
          quiet_enabled: boolean;
          quiet_end: string;
          quiet_mentions: boolean;
          quiet_start: string;
          share_phone_presence: boolean;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          quiet_enabled?: boolean;
          quiet_end?: string;
          quiet_mentions?: boolean;
          quiet_start?: string;
          share_phone_presence?: boolean;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          created_at?: string;
          quiet_enabled?: boolean;
          quiet_end?: string;
          quiet_mentions?: boolean;
          quiet_start?: string;
          share_phone_presence?: boolean;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'push_settings_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: true;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      push_subscriptions: {
        Row: {
          auth: string;
          created_at: string;
          endpoint: string;
          id: string;
          last_success_at: string | null;
          p256dh: string;
          updated_at: string;
          user_agent: string | null;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          auth: string;
          created_at?: string;
          endpoint: string;
          id?: string;
          last_success_at?: string | null;
          p256dh: string;
          updated_at?: string;
          user_agent?: string | null;
          user_id: string;
        };
        Update: {
          auth?: string;
          created_at?: string;
          endpoint?: string;
          id?: string;
          last_success_at?: string | null;
          p256dh?: string;
          updated_at?: string;
          user_agent?: string | null;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'push_subscriptions_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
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
      storage_cleanup: {
        Row: {
          attempts: number;
          bucket: string;
          created_at: string;
          id: number;
          last_error: string | null;
          name: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          attempts?: number;
          bucket: string;
          created_at?: string;
          id?: never;
          last_error?: string | null;
          name: string;
          updated_at?: string;
        };
        Update: {
          attempts?: number;
          bucket?: string;
          created_at?: string;
          id?: never;
          last_error?: string | null;
          name?: string;
          updated_at?: string;
        };
        Relationships: [];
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
      act_as_user: { Args: { p_user_id: string }; Returns: string[] };
      active_member_ids: { Args: { p_club_id: string }; Returns: string[] };
      add_club_emoji: {
        Args: { p_animated?: boolean; p_club_id: string; p_name: string; p_path: string };
        Returns: {
          animated: boolean;
          club_id: string;
          created_at: string;
          created_by: string | null;
          id: string;
          name: string;
          path: string;
          updated_at: string;
        };
        SetofOptions: {
          from: '*';
          to: 'club_emoji';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      add_fund_entry: {
        Args: {
          p_amount_cents: number;
          p_club_id: string;
          p_kind: string;
          p_note: string;
          p_period: string;
          p_receipt_path: string;
          p_user_id: string;
        };
        Returns: string;
      };
      add_mood_reply: {
        Args: { p_author_id: string; p_body: string; p_week_id: string };
        Returns: {
          author_id: string;
          body: string;
          created_at: string;
          id: string;
          updated_at: string;
          user_id: string;
          week_id: string;
        };
        SetofOptions: {
          from: '*';
          to: 'mood_replies';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      add_photo_comment: {
        Args: { p_body: string; p_owner_id: string; p_reply_to?: string };
        Returns: {
          body: string;
          created_at: string;
          id: string;
          owner_id: string;
          photo_key: string;
          reply_to: string | null;
          updated_at: string;
          user_id: string;
        };
        SetofOptions: {
          from: '*';
          to: 'profile_photo_comments';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      add_poll_option: {
        Args: { p_label: string; p_poll_id: string };
        Returns: {
          club_id: string;
          created_at: string;
          created_by: string | null;
          id: string;
          label: string;
          poll_id: string;
          position: number;
          updated_at: string;
        };
        SetofOptions: {
          from: '*';
          to: 'poll_options';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      assign_organizer: {
        Args: { p_week_id: string };
        Returns: {
          assigned_by: string | null;
          club_id: string;
          created_at: string;
          ends_on: string;
          id: string;
          kept_turn: boolean;
          note: string | null;
          rotation_position: number | null;
          rotation_user_id: string | null;
          skipped_by: string | null;
          source: Database['public']['Enums']['assignment_source'];
          starts_on: string;
          status: Database['public']['Enums']['assignment_status'];
          swap_settled: boolean;
          unit: string;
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
      attendance_lock_at: {
        Args: {
          p_event: Omit<
            Database['public']['Tables']['events']['Row'],
            Database['public']['Tables']['events']['ComputedFields']
          >;
        };
        Returns: string;
      };
      auto_check_in: {
        Args: { p_accuracy?: number; p_lat: number; p_lng: number };
        Returns: {
          event_id: string;
          title: string;
        }[];
      };
      auto_check_in_pending: { Args: Record<PropertyKey, never>; Returns: boolean };
      award_event_photo: { Args: { p_event_id: string; p_user_id: string }; Returns: undefined };
      badge_count: { Args: { p_user_id: string }; Returns: number };
      bootstrap_club: { Args: { p_admin_email: string; p_club_name: string }; Returns: string };
      call_heartbeat: { Args: { p_call_id: string }; Returns: boolean };
      can_access_chat_photo: { Args: { p_name: string; p_write: boolean }; Returns: boolean };
      can_access_event_photo: { Args: { p_name: string; p_write: boolean }; Returns: boolean };
      can_access_fund_receipt: { Args: { p_name: string; p_write: boolean }; Returns: boolean };
      can_access_week: { Args: { p_week_id: string }; Returns: boolean };
      can_create_event: {
        Args: {
          p_category: Database['public']['Enums']['event_category'];
          p_club_id: string;
          p_starts_at: string;
        };
        Returns: boolean;
      };
      can_manage_channel: { Args: { p_channel_id: string }; Returns: boolean };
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
      can_see_channel: { Args: { p_channel_id: string }; Returns: boolean };
      can_see_gamble_bets: { Args: { p_message_id: string }; Returns: boolean };
      can_see_poll: { Args: { p_poll_id: string }; Returns: boolean };
      can_use_call_topic: { Args: { p_topic: string }; Returns: boolean };
      can_use_club_emoji_folder: { Args: { p_name: string }; Returns: boolean };
      can_use_presence_topic: { Args: { p_topic: string }; Returns: boolean };
      can_use_typing_topic: { Args: { p_topic: string }; Returns: boolean };
      can_volunteer: { Args: { p_user_id: string; p_week_id: string }; Returns: boolean };
      cancel_event: {
        Args: { p_event_id: string; p_reason?: string };
        Returns: {
          attendance_confirmed_at: string | null;
          attendance_settled_at: string | null;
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
          lat: number | null;
          lng: number | null;
          location: string;
          organizer_id: string | null;
          pinned: boolean;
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
      cancel_scheduled_message: { Args: { p_id: string }; Returns: undefined };
      channel_audience: { Args: { p_channel_id: string }; Returns: string[] };
      channel_is_protected: { Args: { p_slug: string }; Returns: boolean };
      chat_channel_for_url: {
        Args: { p_club_id: string; p_url: string };
        Returns: {
          clears_each_turn: boolean;
          club_id: string;
          created_at: string;
          created_by: string | null;
          description: string;
          direct_key: string | null;
          expires_at: string | null;
          expiry_warned: boolean;
          id: string;
          is_archived: boolean;
          kind: string;
          name: string;
          photo_path: string | null;
          position: number;
          slug: string;
          updated_at: string;
          visibility: string;
          wallpaper_path: string | null;
        };
        SetofOptions: {
          from: '*';
          to: 'chat_channels';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      chat_overview: { Args: { p_club_id: string }; Returns: Json };
      chat_server_time: { Args: Record<PropertyKey, never>; Returns: string };
      chat_unread_for: { Args: { p_channel_id: string; p_user_id: string }; Returns: number };
      chat_unread_lines: {
        Args: { p_channel_id: string; p_direct: boolean; p_latest: string; p_user_id: string };
        Returns: string;
      };
      check_dispatch_secret: { Args: { p_secret: string }; Returns: undefined };
      check_in: { Args: { p_event_id: string; p_here?: boolean }; Returns: undefined };
      check_poll_writable: {
        Args: {
          p_poll: Omit<
            Database['public']['Tables']['polls']['Row'],
            Database['public']['Tables']['polls']['ComputedFields']
          >;
        };
        Returns: undefined;
      };
      claim_job: {
        Args: { p_club_id: string; p_job_key: string; p_period_key: string };
        Returns: boolean;
      };
      claim_push_deliveries: { Args: { p_limit?: number; p_secret: string }; Returns: Json };
      claim_storage_cleanup: { Args: { p_limit?: number; p_secret: string }; Returns: Json };
      clear_channel: { Args: { p_channel_id: string }; Returns: number };
      close_due_polls: { Args: { p_now?: string }; Returns: number };
      club_leaderboard: {
        Args: { p_club_id: string; p_period?: string };
        Returns: {
          attend_streak: number;
          attended: number;
          failed: number;
          organize_streak: number;
          organized: number;
          points: number;
          rank: number;
          user_id: string;
        }[];
      };
      club_scores: {
        Args: { p_club_id: string };
        Returns: {
          attended: number;
          failed: number;
          organized: number;
          points: number;
          user_id: string;
        }[];
      };
      club_scores_internal: {
        Args: { p_club_id: string };
        Returns: {
          points: number;
          user_id: string;
        }[];
      };
      club_week_start: { Args: { p_at?: string; p_club_id: string }; Returns: string };
      complete_push_deliveries: { Args: { p_results: Json; p_secret: string }; Returns: undefined };
      complete_storage_cleanup: {
        Args: { p_done: number[]; p_error?: string; p_secret: string };
        Returns: undefined;
      };
      compute_week_summary: { Args: { p_week_id: string }; Returns: Json };
      confirm_attendance: {
        Args: { p_event_id: string; p_user_ids: string[] };
        Returns: undefined;
      };
      count_label: { Args: { p_n: number }; Returns: string };
      create_channel: {
        Args: {
          p_club_id: string;
          p_description: string;
          p_expires_days?: number;
          p_member_ids?: string[];
          p_name: string;
        };
        Returns: {
          clears_each_turn: boolean;
          club_id: string;
          created_at: string;
          created_by: string | null;
          description: string;
          direct_key: string | null;
          expires_at: string | null;
          expiry_warned: boolean;
          id: string;
          is_archived: boolean;
          kind: string;
          name: string;
          photo_path: string | null;
          position: number;
          slug: string;
          updated_at: string;
          visibility: string;
          wallpaper_path: string | null;
        };
        SetofOptions: {
          from: '*';
          to: 'chat_channels';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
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
          attendance_confirmed_at: string | null;
          attendance_settled_at: string | null;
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
          lat: number | null;
          lng: number | null;
          location: string;
          organizer_id: string | null;
          pinned: boolean;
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
      create_poll: {
        Args: {
          p_channel_id: string;
          p_closes_at?: string;
          p_club_id: string;
          p_event_id: string;
          p_options: string[];
          p_question: string;
          p_request_id: string;
        };
        Returns: {
          channel_id: string | null;
          closes_at: string | null;
          club_id: string;
          created_at: string;
          created_by: string | null;
          event_id: string | null;
          id: string;
          question: string;
          request_id: string;
          resolved_at: string | null;
          resolved_by: string | null;
          updated_at: string;
        };
        SetofOptions: {
          from: '*';
          to: 'polls';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      create_turn: {
        Args: { p_club_id: string; p_start: string };
        Returns: {
          assigned_by: string | null;
          club_id: string;
          created_at: string;
          ends_on: string;
          id: string;
          kept_turn: boolean;
          note: string | null;
          rotation_position: number | null;
          rotation_user_id: string | null;
          skipped_by: string | null;
          source: Database['public']['Enums']['assignment_source'];
          starts_on: string;
          status: Database['public']['Enums']['assignment_status'];
          swap_settled: boolean;
          unit: string;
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
      current_turn: {
        Args: { p_club_id: string; p_day: string };
        Returns: {
          assigned_by: string | null;
          club_id: string;
          created_at: string;
          ends_on: string;
          id: string;
          kept_turn: boolean;
          note: string | null;
          rotation_position: number | null;
          rotation_user_id: string | null;
          skipped_by: string | null;
          source: Database['public']['Enums']['assignment_source'];
          starts_on: string;
          status: Database['public']['Enums']['assignment_status'];
          swap_settled: boolean;
          unit: string;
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
      day_name: { Args: { p_day: number }; Returns: string };
      delete_club_emoji: { Args: { p_id: string }; Returns: undefined };
      delete_event_expense: { Args: { p_expense_id: string }; Returns: undefined };
      delete_event_settlement: { Args: { p_settlement_id: string }; Returns: undefined };
      delete_fund_entry: { Args: { p_entry_id: string }; Returns: string };
      delete_message: { Args: { p_message_id: string }; Returns: undefined };
      delete_mood_reply: { Args: { p_id: string }; Returns: undefined };
      delete_photo_comment: { Args: { p_comment_id: string }; Returns: undefined };
      delete_poll: { Args: { p_poll_id: string }; Returns: undefined };
      delete_push_subscription: { Args: { p_endpoint: string }; Returns: undefined };
      dismiss_delivery: { Args: { p_delivery_id: string }; Returns: undefined };
      distance_m: {
        Args: { p_lat1: number; p_lat2: number; p_lng1: number; p_lng2: number };
        Returns: number;
      };
      edit_message: {
        Args: { p_body: string; p_message_id: string };
        Returns: {
          body: string;
          channel_id: string;
          client_id: string | null;
          club_id: string;
          created_at: string;
          deleted_at: string | null;
          edited_at: string | null;
          emoji_size: number | null;
          expires_at: string | null;
          forwarded: boolean;
          gift: boolean;
          id: string;
          kind: string;
          live_until: string | null;
          location: Json | null;
          mentions: string[];
          opened_by: string[];
          payload: NonNullable<Json>;
          photos: NonNullable<Json>;
          pinned_at: string | null;
          pinned_by: string | null;
          reply_to: string | null;
          sender_id: string | null;
          updated_at: string;
          view_once: boolean;
        };
        SetofOptions: {
          from: '*';
          to: 'chat_messages';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      end_out: { Args: { p_status_id: string }; Returns: undefined };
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
      ensure_default_channels: { Args: { p_club_id: string }; Returns: undefined };
      ensure_future_week: {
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
      ensure_turn: {
        Args: { p_club_id: string; p_day: string };
        Returns: {
          assigned_by: string | null;
          club_id: string;
          created_at: string;
          ends_on: string;
          id: string;
          kept_turn: boolean;
          note: string | null;
          rotation_position: number | null;
          rotation_user_id: string | null;
          skipped_by: string | null;
          source: Database['public']['Enums']['assignment_source'];
          starts_on: string;
          status: Database['public']['Enums']['assignment_status'];
          swap_settled: boolean;
          unit: string;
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
      event_channel_slug: {
        Args: { p_category: Database['public']['Enums']['event_category'] };
        Returns: string;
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
      expense_member: { Args: { p_club_id: string; p_user_id: string }; Returns: boolean };
      expire_direct_messages: { Args: { p_now?: string }; Returns: number };
      expire_timed_messages: { Args: { p_now?: string }; Returns: number };
      format_event_when: {
        Args: {
          p_event: Omit<
            Database['public']['Tables']['events']['Row'],
            Database['public']['Tables']['events']['ComputedFields']
          >;
        };
        Returns: string;
      };
      fund_link_opened: { Args: { p_club_id: string }; Returns: undefined };
      fund_member_summary: {
        Args: { p_club_id: string };
        Returns: {
          adjustment_cents: number;
          last_paid_at: string;
          link_opened_at: string;
          paid_cents: number;
          starter_fee_cents: number;
          user_id: string;
        }[];
      };
      fund_money: { Args: { p_cents: number }; Returns: string };
      gamble_answer: { Args: { p_message_id: string }; Returns: number };
      gamble_bet_counts: {
        Args: { p_message_ids: string[] };
        Returns: {
          bets: number;
          message_id: string;
        }[];
      };
      gamble_validate: {
        Args: { p_a: string; p_b: string; p_correct: number; p_question: string };
        Returns: undefined;
      };
      get_invitation: { Args: { p_token: string }; Returns: Json };
      home_week: { Args: { p_club_id: string }; Returns: Json };
      iban_valid: { Args: { p_iban: string }; Returns: boolean };
      in_quiet_hours: { Args: { p_at?: string; p_user_id: string }; Returns: boolean };
      is_anniversary: { Args: { p_date: string; p_today: string }; Returns: boolean };
      is_club_admin: { Args: { p_club_id: string }; Returns: boolean };
      is_club_member: { Args: { p_club_id: string }; Returns: boolean };
      is_reaction_emoji: { Args: { p_emoji: string }; Returns: boolean };
      is_viewing_chat: { Args: { p_channel_id: string; p_user_id: string }; Returns: boolean };
      join_call: {
        Args: { p_call_id: string };
        Returns: {
          answered_at: string | null;
          channel_id: string;
          club_id: string;
          created_at: string;
          ended_at: string | null;
          id: string;
          started_by: string | null;
          updated_at: string;
          video: boolean;
        };
        SetofOptions: {
          from: '*';
          to: 'calls';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      kick_push_dispatch: { Args: Record<PropertyKey, never>; Returns: undefined };
      leave_call: { Args: { p_call_id: string; p_decline?: boolean }; Returns: undefined };
      location_value: { Args: { p_acc: number; p_lat: number; p_lng: number }; Returns: Json };
      mark_channel_read: { Args: { p_at?: string; p_channel_id: string }; Returns: undefined };
      mark_channel_unread: { Args: { p_channel_id: string }; Returns: undefined };
      mark_phone_reachable: { Args: Record<PropertyKey, never>; Returns: undefined };
      mark_voice_played: { Args: { p_message_id: string }; Returns: undefined };
      member_falling_behind: { Args: { p_club_id: string; p_user_id: string }; Returns: boolean };
      member_full_name: { Args: { p_user_id: string }; Returns: string };
      member_rank_text: { Args: { p_club_id: string; p_user_id: string }; Returns: string };
      member_short_name: { Args: { p_user_id: string }; Returns: string };
      member_top_emojis: {
        Args: { p_club_id: string; p_user_id: string };
        Returns: {
          emoji: string;
          uses: number;
        }[];
      };
      message_preview: {
        Args: {
          p_msg: Omit<
            Database['public']['Tables']['chat_messages']['Row'],
            Database['public']['Tables']['chat_messages']['ComputedFields']
          >;
        };
        Returns: string;
      };
      my_gamble_turn: {
        Args: { p_channel_id: string };
        Returns: {
          option_a: string;
          option_b: string;
          question: string;
        }[];
      };
      new_push_action: {
        Args: { p_action: string; p_target: string; p_user_id: string };
        Returns: string;
      };
      next_in_rotation: {
        Args: { p_after_position: number; p_club_id: string };
        Returns: {
          rotation_position: number;
          user_id: string;
        }[];
      };
      offer_next_organizer: { Args: { p_week_id: string }; Returns: string };
      open_direct_chat: {
        Args: { p_club_id: string; p_user_id: string };
        Returns: {
          clears_each_turn: boolean;
          club_id: string;
          created_at: string;
          created_by: string | null;
          description: string;
          direct_key: string | null;
          expires_at: string | null;
          expiry_warned: boolean;
          id: string;
          is_archived: boolean;
          kind: string;
          name: string;
          photo_path: string | null;
          position: number;
          slug: string;
          updated_at: string;
          visibility: string;
          wallpaper_path: string | null;
        };
        SetofOptions: {
          from: '*';
          to: 'chat_channels';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      open_gamble_free: { Args: { p_message_id: string }; Returns: undefined };
      open_hidden_photo: { Args: { p_message_id: string }; Returns: Json };
      organizer_excused: { Args: { p_week_id: string }; Returns: boolean };
      override_organizer: {
        Args: { p_user_id: string; p_week_id: string };
        Returns: {
          assigned_by: string | null;
          club_id: string;
          created_at: string;
          ends_on: string;
          id: string;
          kept_turn: boolean;
          note: string | null;
          rotation_position: number | null;
          rotation_user_id: string | null;
          skipped_by: string | null;
          source: Database['public']['Enums']['assignment_source'];
          starts_on: string;
          status: Database['public']['Enums']['assignment_status'];
          swap_settled: boolean;
          unit: string;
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
      place_gamble_bet: {
        Args: { p_choice: number; p_message_id: string; p_stake: number };
        Returns: {
          choice: number;
          club_id: string;
          created_at: string;
          message_id: string;
          payout: number;
          stake: number;
          updated_at: string;
          user_id: string;
          won: boolean;
        };
        SetofOptions: {
          from: '*';
          to: 'chat_gamble_bets';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      poll_is_open: {
        Args: {
          p_poll: Omit<
            Database['public']['Tables']['polls']['Row'],
            Database['public']['Tables']['polls']['ComputedFields']
          >;
        };
        Returns: boolean;
      };
      poll_winners: { Args: { p_poll_id: string }; Returns: string };
      post_channel_change: {
        Args: {
          p_channel: Omit<
            Database['public']['Tables']['chat_channels']['Row'],
            Database['public']['Tables']['chat_channels']['ComputedFields']
          >;
          p_user_id: string;
          p_what: string;
        };
        Returns: undefined;
      };
      post_system_message: {
        Args: { p_body: string; p_club_id: string; p_payload?: Json; p_slug: string };
        Returns: undefined;
      };
      preview_rotation: {
        Args: { p_club_id: string; p_count?: number };
        Returns: {
          assigned: boolean;
          ends_on: string;
          user_id: string;
          week_start: string;
        }[];
      };
      profile_photo_key: { Args: { p_owner_id: string }; Returns: string };
      purge_channel_messages: { Args: { p_before: string; p_channel_id: string }; Returns: number };
      push_actions_for: {
        Args: {
          p_delivery: Omit<
            Database['public']['Tables']['notification_deliveries']['Row'],
            Database['public']['Tables']['notification_deliveries']['ComputedFields']
          >;
        };
        Returns: Json;
      };
      push_delay_status: { Args: Record<PropertyKey, never>; Returns: Json };
      push_sweep: { Args: Record<PropertyKey, never>; Returns: undefined };
      queue_phone_checkins: { Args: Record<PropertyKey, never>; Returns: number };
      record_event_settlement: {
        Args: { p_amount_cents: number; p_event_id: string; p_from: string; p_to: string };
        Returns: string;
      };
      refresh_all_member_titles: { Args: { p_announce?: boolean }; Returns: number };
      refresh_member_titles: { Args: { p_announce?: boolean; p_club_id: string }; Returns: number };
      release_quiet_pushes: { Args: Record<PropertyKey, never>; Returns: number };
      reopen_out: { Args: { p_status_id: string }; Returns: undefined };
      repeat_last_week: { Args: { p_week_id: string }; Returns: number };
      report_fund_payment: {
        Args: { p_amount_cents: number; p_club_id: string; p_note: string; p_period: string };
        Returns: string;
      };
      request_organizer_replacement: {
        Args: { p_note?: string; p_week_id: string };
        Returns: {
          assigned_by: string | null;
          club_id: string;
          created_at: string;
          ends_on: string;
          id: string;
          kept_turn: boolean;
          note: string | null;
          rotation_position: number | null;
          rotation_user_id: string | null;
          skipped_by: string | null;
          source: Database['public']['Enums']['assignment_source'];
          starts_on: string;
          status: Database['public']['Enums']['assignment_status'];
          swap_settled: boolean;
          unit: string;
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
      resolve_poll: {
        Args: { p_poll_id: string };
        Returns: {
          channel_id: string | null;
          closes_at: string | null;
          club_id: string;
          created_at: string;
          created_by: string | null;
          event_id: string | null;
          id: string;
          question: string;
          request_id: string;
          resolved_at: string | null;
          resolved_by: string | null;
          updated_at: string;
        };
        SetofOptions: {
          from: '*';
          to: 'polls';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      resolve_turn: {
        Args: { p_id: string };
        Returns: {
          assigned_by: string | null;
          club_id: string;
          created_at: string;
          ends_on: string;
          id: string;
          kept_turn: boolean;
          note: string | null;
          rotation_position: number | null;
          rotation_user_id: string | null;
          skipped_by: string | null;
          source: Database['public']['Enums']['assignment_source'];
          starts_on: string;
          status: Database['public']['Enums']['assignment_status'];
          swap_settled: boolean;
          unit: string;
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
      respond_organizer_offer: {
        Args: { p_accept: boolean; p_week_id: string };
        Returns: undefined;
      };
      respond_out: { Args: { p_answer: string; p_status_id: string }; Returns: undefined };
      respond_volunteer_request: {
        Args: { p_approve: boolean; p_request_id: string };
        Returns: undefined;
      };
      review_fund_entry: { Args: { p_confirm: boolean; p_entry_id: string }; Returns: undefined };
      revoke_invitation: { Args: { p_invitation_id: string }; Returns: undefined };
      rotation_pointer: { Args: { p_before: string; p_club_id: string }; Returns: number };
      run_channel_expiry: { Args: { p_now?: string }; Returns: number };
      run_chat_jobs: { Args: { p_club_id: string; p_now: string }; Returns: Json };
      run_cleanup: { Args: Record<PropertyKey, never>; Returns: Json };
      run_club_jobs: { Args: { p_club_id: string; p_now: string }; Returns: Json };
      run_event_jobs: { Args: { p_club_id: string; p_now: string }; Returns: Json };
      run_missed_messages: { Args: { p_club_id: string; p_now: string }; Returns: number };
      run_organizer_offer_jobs: { Args: { p_club_id: string; p_now?: string }; Returns: Json };
      run_photo_reminders: { Args: { p_club_id: string; p_now?: string }; Returns: number };
      run_push_action: { Args: { p_token: string }; Returns: Json };
      run_reminder_jobs: { Args: { p_club_id: string; p_now: string }; Returns: Json };
      run_scheduled_jobs: { Args: { p_now?: string }; Returns: Json };
      run_score_jobs: { Args: { p_club_id: string; p_now?: string }; Returns: Json };
      run_turn_clears: { Args: { p_club_id: string; p_now?: string }; Returns: number };
      run_volunteer_jobs: { Args: { p_club_id: string; p_now?: string }; Returns: Json };
      save_event_expense: {
        Args: {
          p_amount_cents: number;
          p_event_id: string;
          p_expense_id: string;
          p_paid_by: string;
          p_shares: Json;
          p_title: string;
        };
        Returns: string;
      };
      save_push_subscription: {
        Args: { p_auth: string; p_endpoint: string; p_p256dh: string; p_user_agent?: string };
        Returns: undefined;
      };
      schedule_message: {
        Args: { p_body: string; p_channel_id: string; p_mentions?: string[]; p_send_at: string };
        Returns: {
          body: string;
          channel_id: string;
          club_id: string;
          created_at: string;
          error: string | null;
          id: string;
          mentions: string[];
          message_id: string | null;
          send_at: string;
          status: string;
          updated_at: string;
          user_id: string;
        };
        SetofOptions: {
          from: '*';
          to: 'chat_scheduled_messages';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      schedule_minute: { Args: { p: Json }; Returns: number };
      schedule_ts: { Args: { p_slot: Json; p_tz: string; p_week_start: string }; Returns: string };
      search_messages: {
        Args: { p_channel_id?: string; p_club_id: string; p_query: string };
        Returns: {
          body: string;
          channel_id: string;
          created_at: string;
          id: string;
          sender_id: string;
        }[];
      };
      send_big_emoji: {
        Args: { p_channel_id: string; p_client_id?: string; p_emoji: string; p_size: number };
        Returns: {
          body: string;
          channel_id: string;
          client_id: string | null;
          club_id: string;
          created_at: string;
          deleted_at: string | null;
          edited_at: string | null;
          emoji_size: number | null;
          expires_at: string | null;
          forwarded: boolean;
          gift: boolean;
          id: string;
          kind: string;
          live_until: string | null;
          location: Json | null;
          mentions: string[];
          opened_by: string[];
          payload: NonNullable<Json>;
          photos: NonNullable<Json>;
          pinned_at: string | null;
          pinned_by: string | null;
          reply_to: string | null;
          sender_id: string | null;
          updated_at: string;
          view_once: boolean;
        };
        SetofOptions: {
          from: '*';
          to: 'chat_messages';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      send_checkin_reminders: { Args: { p_now?: string }; Returns: number };
      send_gamble: {
        Args: {
          p_channel_id: string;
          p_client_id?: string;
          p_correct: number;
          p_option_a: string;
          p_option_b: string;
          p_photos: Json;
          p_question: string;
          p_reply_to?: string;
        };
        Returns: {
          body: string;
          channel_id: string;
          client_id: string | null;
          club_id: string;
          created_at: string;
          deleted_at: string | null;
          edited_at: string | null;
          emoji_size: number | null;
          expires_at: string | null;
          forwarded: boolean;
          gift: boolean;
          id: string;
          kind: string;
          live_until: string | null;
          location: Json | null;
          mentions: string[];
          opened_by: string[];
          payload: NonNullable<Json>;
          photos: NonNullable<Json>;
          pinned_at: string | null;
          pinned_by: string | null;
          reply_to: string | null;
          sender_id: string | null;
          updated_at: string;
          view_once: boolean;
        };
        SetofOptions: {
          from: '*';
          to: 'chat_messages';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      send_location: {
        Args: {
          p_accuracy?: number;
          p_channel_id: string;
          p_client_id?: string;
          p_forwarded?: boolean;
          p_lat: number;
          p_live_minutes?: number;
          p_lng: number;
        };
        Returns: {
          body: string;
          channel_id: string;
          client_id: string | null;
          club_id: string;
          created_at: string;
          deleted_at: string | null;
          edited_at: string | null;
          emoji_size: number | null;
          expires_at: string | null;
          forwarded: boolean;
          gift: boolean;
          id: string;
          kind: string;
          live_until: string | null;
          location: Json | null;
          mentions: string[];
          opened_by: string[];
          payload: NonNullable<Json>;
          photos: NonNullable<Json>;
          pinned_at: string | null;
          pinned_by: string | null;
          reply_to: string | null;
          sender_id: string | null;
          updated_at: string;
          view_once: boolean;
        };
        SetofOptions: {
          from: '*';
          to: 'chat_messages';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      send_lock_test: { Args: Record<PropertyKey, never>; Returns: string };
      send_message: {
        Args: {
          p_body: string;
          p_channel_id: string;
          p_client_id?: string;
          p_expires_in?: number;
          p_forwarded?: boolean;
          p_gift?: boolean;
          p_mentions?: string[];
          p_photos?: Json;
          p_reply_to?: string;
          p_view_once?: boolean;
        };
        Returns: {
          body: string;
          channel_id: string;
          client_id: string | null;
          club_id: string;
          created_at: string;
          deleted_at: string | null;
          edited_at: string | null;
          emoji_size: number | null;
          expires_at: string | null;
          forwarded: boolean;
          gift: boolean;
          id: string;
          kind: string;
          live_until: string | null;
          location: Json | null;
          mentions: string[];
          opened_by: string[];
          payload: NonNullable<Json>;
          photos: NonNullable<Json>;
          pinned_at: string | null;
          pinned_by: string | null;
          reply_to: string | null;
          sender_id: string | null;
          updated_at: string;
          view_once: boolean;
        };
        SetofOptions: {
          from: '*';
          to: 'chat_messages';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      send_message_before: {
        Args: {
          p_body: string;
          p_channel_id: string;
          p_client_id?: string;
          p_deadline: string;
          p_expires_in?: number;
          p_forwarded?: boolean;
          p_gift?: boolean;
          p_mentions?: string[];
          p_photos?: Json;
          p_reply_to?: string;
          p_view_once?: boolean;
        };
        Returns: {
          body: string;
          channel_id: string;
          client_id: string | null;
          club_id: string;
          created_at: string;
          deleted_at: string | null;
          edited_at: string | null;
          emoji_size: number | null;
          expires_at: string | null;
          forwarded: boolean;
          gift: boolean;
          id: string;
          kind: string;
          live_until: string | null;
          location: Json | null;
          mentions: string[];
          opened_by: string[];
          payload: NonNullable<Json>;
          photos: NonNullable<Json>;
          pinned_at: string | null;
          pinned_by: string | null;
          reply_to: string | null;
          sender_id: string | null;
          updated_at: string;
          view_once: boolean;
        };
        SetofOptions: {
          from: '*';
          to: 'chat_messages';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      send_scheduled_messages: { Args: { p_now?: string }; Returns: number };
      send_test_push: { Args: Record<PropertyKey, never>; Returns: undefined };
      set_channel_access: {
        Args: { p_channel_id: string; p_member_ids: string[] };
        Returns: {
          clears_each_turn: boolean;
          club_id: string;
          created_at: string;
          created_by: string | null;
          description: string;
          direct_key: string | null;
          expires_at: string | null;
          expiry_warned: boolean;
          id: string;
          is_archived: boolean;
          kind: string;
          name: string;
          photo_path: string | null;
          position: number;
          slug: string;
          updated_at: string;
          visibility: string;
          wallpaper_path: string | null;
        };
        SetofOptions: {
          from: '*';
          to: 'chat_channels';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      set_channel_expiry: {
        Args: { p_channel_id: string; p_days: number };
        Returns: {
          clears_each_turn: boolean;
          club_id: string;
          created_at: string;
          created_by: string | null;
          description: string;
          direct_key: string | null;
          expires_at: string | null;
          expiry_warned: boolean;
          id: string;
          is_archived: boolean;
          kind: string;
          name: string;
          photo_path: string | null;
          position: number;
          slug: string;
          updated_at: string;
          visibility: string;
          wallpaper_path: string | null;
        };
        SetofOptions: {
          from: '*';
          to: 'chat_channels';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      set_channel_member_rows: {
        Args: {
          p_channel: Omit<
            Database['public']['Tables']['chat_channels']['Row'],
            Database['public']['Tables']['chat_channels']['ComputedFields']
          >;
          p_user_ids: string[];
        };
        Returns: undefined;
      };
      set_channel_muted: { Args: { p_channel_id: string; p_muted: boolean }; Returns: undefined };
      set_channel_photo: { Args: { p_channel_id: string; p_path: string }; Returns: undefined };
      set_channel_wallpaper: { Args: { p_channel_id: string; p_path: string }; Returns: undefined };
      set_event_organizer: { Args: { p_event_id: string; p_user_id: string }; Returns: undefined };
      set_event_pinned: {
        Args: { p_event_id: string; p_pinned: boolean };
        Returns: {
          attendance_confirmed_at: string | null;
          attendance_settled_at: string | null;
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
          lat: number | null;
          lng: number | null;
          location: string;
          organizer_id: string | null;
          pinned: boolean;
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
      set_event_spot: {
        Args: { p_event_id: string; p_lat: number; p_lng: number };
        Returns: undefined;
      };
      set_fund_member: {
        Args: {
          p_adjustment_cents: number;
          p_club_id: string;
          p_starter_fee_cents: number;
          p_user_id: string;
        };
        Returns: undefined;
      };
      set_fund_pay_link: { Args: { p_club_id: string; p_link: string }; Returns: undefined };
      set_fund_rules: { Args: { p_club_id: string; p_rules: string }; Returns: undefined };
      set_fund_settings: {
        Args: { p_club_id: string; p_iban: string; p_monthly_cents: number; p_recipient: string };
        Returns: undefined;
      };
      set_member_gamble_every: {
        Args: {
          p_club_id: string;
          p_every: number;
          p_option_a?: string;
          p_option_b?: string;
          p_question?: string;
          p_user_id: string;
        };
        Returns: undefined;
      };
      set_member_gift_photos: {
        Args: { p_club_id: string; p_on: boolean; p_user_id: string };
        Returns: undefined;
      };
      set_member_score: {
        Args: {
          p_attended: number;
          p_club_id: string;
          p_failed: number;
          p_organized: number;
          p_reason: string;
          p_user_id: string;
        };
        Returns: undefined;
      };
      set_message_gamble: {
        Args: {
          p_correct: number;
          p_message_id: string;
          p_option_a: string;
          p_option_b: string;
          p_question: string;
        };
        Returns: undefined;
      };
      set_message_gift: { Args: { p_gift: boolean; p_message_id: string }; Returns: undefined };
      set_message_pin: { Args: { p_message_id: string; p_pinned: boolean }; Returns: undefined };
      set_mood_like: {
        Args: { p_author_id: string; p_liked: boolean; p_week_id: string };
        Returns: number;
      };
      set_mood_reaction: {
        Args: { p_author_id: string; p_emoji: string; p_week_id: string };
        Returns: undefined;
      };
      set_my_day: {
        Args: {
          p_club_id: string;
          p_date: string;
          p_state: Database['public']['Enums']['availability_state'];
        };
        Returns: undefined;
      };
      set_nickname: {
        Args: { p_nickname: string; p_user_id: string };
        Returns: {
          avatar_path: string | null;
          avatar_url: string | null;
          birthday: string | null;
          created_at: string;
          email: string;
          first_name: string;
          id: string;
          last_name: string;
          last_seen_at: string | null;
          nickname: string | null;
          reachable_at: string | null;
          theme: string;
          updated_at: string;
        };
        SetofOptions: {
          from: '*';
          to: 'profiles';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      set_notification_preference: {
        Args: { p_category: string; p_in_app: boolean; p_push: boolean };
        Returns: undefined;
      };
      set_out_hype: { Args: { p_hype: number; p_status_id: string }; Returns: undefined };
      set_out_tipsy: { Args: { p_status_id: string; p_tipsy: number }; Returns: undefined };
      set_phone_presence: { Args: { p_share: boolean }; Returns: undefined };
      set_photo_comment_like: { Args: { p_comment_id: string; p_liked: boolean }; Returns: number };
      set_photo_reaction: { Args: { p_emoji: string; p_owner_id: string }; Returns: undefined };
      set_poll_vote: { Args: { p_option_id: string; p_vote: boolean }; Returns: undefined };
      set_quiet_hours: {
        Args: { p_enabled: boolean; p_end: string; p_mentions: boolean; p_start: string };
        Returns: undefined;
      };
      set_reaction: { Args: { p_emoji: string; p_message_id: string }; Returns: undefined };
      set_rotation_order: { Args: { p_club_id: string; p_user_ids: string[] }; Returns: undefined };
      set_rsvp: {
        Args: { p_event_id: string; p_rsvp: Database['public']['Enums']['rsvp_state'] };
        Returns: undefined;
      };
      set_turn_length: {
        Args: { p_club_id: string; p_length: number; p_unit: string };
        Returns: undefined;
      };
      settle_call: { Args: { p_call_id: string }; Returns: undefined };
      settle_event_attendance: { Args: { p_event_id: string; p_now: string }; Returns: undefined };
      shared_club_id: { Args: { p_user_id: string }; Returns: string };
      shares_club_with: { Args: { p_user_id: string }; Returns: boolean };
      start_call: {
        Args: { p_channel_id: string; p_video?: boolean };
        Returns: {
          answered_at: string | null;
          channel_id: string;
          club_id: string;
          created_at: string;
          ended_at: string | null;
          id: string;
          started_by: string | null;
          updated_at: string;
          video: boolean;
        };
        SetofOptions: {
          from: '*';
          to: 'calls';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      start_out: {
        Args: {
          p_club_id: string;
          p_hype?: number;
          p_minutes: number;
          p_mode: string;
          p_note: string;
          p_photo?: Json;
          p_tipsy?: number;
        };
        Returns: {
          chat_message_id: string | null;
          club_id: string;
          created_at: string;
          ended_at: string | null;
          hype: number | null;
          hype_emoji: string | null;
          id: string;
          mode: string;
          note: string;
          photo: Json | null;
          pushed: boolean;
          tipsy: number | null;
          tipsy_emoji: string | null;
          until: string;
          updated_at: string;
          user_id: string;
        };
        SetofOptions: {
          from: '*';
          to: 'out_statuses';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      stop_acting: { Args: { p_old: string[] }; Returns: undefined };
      stop_live_location: {
        Args: { p_message_id: string };
        Returns: {
          body: string;
          channel_id: string;
          client_id: string | null;
          club_id: string;
          created_at: string;
          deleted_at: string | null;
          edited_at: string | null;
          emoji_size: number | null;
          expires_at: string | null;
          forwarded: boolean;
          gift: boolean;
          id: string;
          kind: string;
          live_until: string | null;
          location: Json | null;
          mentions: string[];
          opened_by: string[];
          payload: NonNullable<Json>;
          photos: NonNullable<Json>;
          pinned_at: string | null;
          pinned_by: string | null;
          reply_to: string | null;
          sender_id: string | null;
          updated_at: string;
          view_once: boolean;
        };
        SetofOptions: {
          from: '*';
          to: 'chat_messages';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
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
      sweep_calls: { Args: Record<PropertyKey, never>; Returns: undefined };
      take_over_organizer: {
        Args: { p_week_id: string };
        Returns: {
          assigned_by: string | null;
          club_id: string;
          created_at: string;
          ends_on: string;
          id: string;
          kept_turn: boolean;
          note: string | null;
          rotation_position: number | null;
          rotation_user_id: string | null;
          skipped_by: string | null;
          source: Database['public']['Enums']['assignment_source'];
          starts_on: string;
          status: Database['public']['Enums']['assignment_status'];
          swap_settled: boolean;
          unit: string;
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
      title_candidates: {
        Args: { p_club_id: string; p_since: string };
        Returns: {
          detail: string;
          title: string;
          user_id: string;
          value: number;
        }[];
      };
      title_catalog: {
        Args: Record<PropertyKey, never>;
        Returns: {
          emoji: string;
          how: string;
          name: string;
          title: string;
        }[];
      };
      touch_chat_view: { Args: { p_channel_id: string; p_viewing?: boolean }; Returns: undefined };
      touch_last_seen: { Args: Record<PropertyKey, never>; Returns: undefined };
      turn_end_at: { Args: { p_club_id: string; p_ends_on: string }; Returns: string };
      turn_end_date: {
        Args: { p_length: number; p_start: string; p_unit: string };
        Returns: string;
      };
      turn_text: { Args: { p_ends: string; p_starts: string }; Returns: string };
      update_channel: {
        Args: { p_archived: boolean; p_channel_id: string; p_description: string; p_name: string };
        Returns: {
          clears_each_turn: boolean;
          club_id: string;
          created_at: string;
          created_by: string | null;
          description: string;
          direct_key: string | null;
          expires_at: string | null;
          expiry_warned: boolean;
          id: string;
          is_archived: boolean;
          kind: string;
          name: string;
          photo_path: string | null;
          position: number;
          slug: string;
          updated_at: string;
          visibility: string;
          wallpaper_path: string | null;
        };
        SetofOptions: {
          from: '*';
          to: 'chat_channels';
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
          attendance_confirmed_at: string | null;
          attendance_settled_at: string | null;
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
          lat: number | null;
          lng: number | null;
          location: string;
          organizer_id: string | null;
          pinned: boolean;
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
      update_live_location: {
        Args: { p_accuracy?: number; p_lat: number; p_lng: number; p_message_id: string };
        Returns: {
          body: string;
          channel_id: string;
          client_id: string | null;
          club_id: string;
          created_at: string;
          deleted_at: string | null;
          edited_at: string | null;
          emoji_size: number | null;
          expires_at: string | null;
          forwarded: boolean;
          gift: boolean;
          id: string;
          kind: string;
          live_until: string | null;
          location: Json | null;
          mentions: string[];
          opened_by: string[];
          payload: NonNullable<Json>;
          photos: NonNullable<Json>;
          pinned_at: string | null;
          pinned_by: string | null;
          reply_to: string | null;
          sender_id: string | null;
          updated_at: string;
          view_once: boolean;
        };
        SetofOptions: {
          from: '*';
          to: 'chat_messages';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      valid_schedule: { Args: { p: Json }; Returns: boolean };
      valid_schedule_slot: { Args: { p: Json }; Returns: boolean };
      validate_event_host: { Args: { p_club_id: string; p_host_id: string }; Returns: undefined };
      volunteer_message_status: {
        Args: {
          p_request: Omit<
            Database['public']['Tables']['organizer_volunteers']['Row'],
            Database['public']['Tables']['organizer_volunteers']['ComputedFields']
          >;
        };
        Returns: undefined;
      };
      volunteer_state: { Args: { p_week_id: string }; Returns: Json };
      volunteer_to_organize: { Args: { p_week_id: string }; Returns: string };
      wants_push: { Args: { p_category: string; p_user_id: string }; Returns: boolean };
      was_at_event: {
        Args: {
          p_event: Omit<
            Database['public']['Tables']['events']['Row'],
            Database['public']['Tables']['events']['ComputedFields']
          >;
          p_user_id: string;
        };
        Returns: boolean;
      };
      week_summary: { Args: { p_week_id: string }; Returns: Json };
    };
    Enums: {
      assignment_source: 'rotation' | 'override' | 'swap';
      assignment_status: 'assigned' | 'replacement_requested';
      availability_state: 'available' | 'maybe' | 'unavailable';
      event_category: 'weekly' | 'monthly_table' | 'trip' | 'other' | 'tournament';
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
      event_category: ['weekly', 'monthly_table', 'trip', 'other', 'tournament'],
      event_status: ['scheduled', 'cancelled'],
      member_role: ['admin', 'member'],
      member_status: ['invited', 'active', 'paused', 'former'],
      rsvp_state: ['attending', 'maybe', 'not_attending'],
    },
  },
} as const;
