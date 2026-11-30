-- Can this user see the student? Admin: all. Staff: managing branch is one of theirs, or a live
-- (not ended) enrollment in a class of one of their branches. Teacher: live enrollment in a class they teach.
CREATE FUNCTION core.can_see_student(p_user_id uuid, p_student_id uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT CASE u.role
    WHEN 'admin' THEN true
    WHEN 'staff' THEN EXISTS (
      SELECT 1 FROM core.user_branches ub
       WHERE ub.user_id = u.id
         AND (ub.branch_id = (SELECT s.branch_id FROM core.students s WHERE s.id = p_student_id)
              OR EXISTS (SELECT 1 FROM core.enrollments e JOIN core.classes c ON c.id = e.class_id
                          WHERE e.student_id = p_student_id AND e.status <> 'ended'
                            AND c.branch_id = ub.branch_id)))
    WHEN 'teacher' THEN EXISTS (
      SELECT 1 FROM core.enrollments e
        JOIN core.class_teachers ct ON ct.class_id = e.class_id
        JOIN core.teachers t ON t.id = ct.teacher_id
       WHERE e.student_id = p_student_id AND e.status <> 'ended' AND t.user_id = u.id)
    ELSE false
  END
  FROM core.users u WHERE u.id = p_user_id
$$;
--> statement-breakpoint
-- Business-rule RAISEs carry CONSTRAINT = <name> so the API maps each to its own error code
CREATE OR REPLACE FUNCTION core.trg_schedules_teacher_in_class() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT core.is_class_teacher(NEW.class_id, NEW.teacher_id) THEN
    RAISE EXCEPTION 'Giáo viên của ca học phải là giáo viên phụ trách lớp'
      USING CONSTRAINT = 'schedule_teacher_not_in_class';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION core.trg_room_in_class_branch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.room_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM core.rooms r JOIN core.classes c ON c.branch_id = r.branch_id
        WHERE r.id = NEW.room_id AND c.id = NEW.class_id) THEN
    RAISE EXCEPTION 'Phòng học phải thuộc cùng cơ sở với lớp'
      USING CONSTRAINT = 'room_not_in_branch';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION core.trg_branch_change_keeps_rooms() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
       SELECT 1 FROM (SELECT class_id, room_id FROM core.class_schedules
                      UNION ALL
                      SELECT class_id, room_id FROM core.sessions) x
         JOIN core.classes c ON c.id = x.class_id
         JOIN core.rooms   r ON r.id = x.room_id
        WHERE (TG_TABLE_NAME = 'classes' AND c.id = NEW.id AND r.branch_id <> NEW.branch_id)
           OR (TG_TABLE_NAME = 'rooms'   AND r.id = NEW.id AND c.branch_id <> NEW.branch_id)) THEN
    RAISE EXCEPTION 'Không thể đổi cơ sở: còn ca học / buổi học dùng phòng của cơ sở khác'
      USING CONSTRAINT = CASE TG_TABLE_NAME WHEN 'classes' THEN 'class_branch_has_rooms'
                                            ELSE 'room_branch_in_use' END;
  END IF;
  RETURN NEW;
END $$;
