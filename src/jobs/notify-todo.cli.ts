// Manual run: pnpm job:notify-todo (prod: node dist/jobs/notify-todo.cli.js)
import { pool } from '../db';
import { runNotifyTodo } from './notify-todo';

runNotifyTodo()
  .catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
