-- v_sessions selects s.*, which is expanded when the view is created: recreate it so it picks up
-- sessions.is_manual and sessions.occurrence_date
DROP VIEW core.v_sessions;
--> statement-breakpoint
CREATE VIEW core.v_sessions AS
SELECT s.*,
       s.starts_at + make_interval(mins => s.duration_min) AS ends_at,
       (s.starts_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date  AS local_date,
       CASE
         WHEN s.status = 'cancelled'                 THEN 'cancelled'
         WHEN s.attendance_taken_at IS NOT NULL      THEN 'attended'
         WHEN now() >= s.starts_at
          AND now() <  s.starts_at + make_interval(mins => s.duration_min) THEN 'in_progress'
         ELSE 'not_attended'
       END AS display_status,
       -- DB-02 "session not attended": start time reached but attendance not saved
       (s.status = 'scheduled' AND s.attendance_taken_at IS NULL AND s.starts_at <= now()) AS needs_attendance,
       -- ATT: attendance opens 15 minutes before the start
       (s.status = 'scheduled' AND now() >= s.starts_at - interval '15 minutes') AS attendance_open
  FROM core.sessions s;
