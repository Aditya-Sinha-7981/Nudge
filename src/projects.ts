import { ValidationError, cleanName } from "./validation";

/** Created by the migration. Used when no project is selected. */
export const INBOX_PROJECT_ID = 1;

export interface Category {
  id: number;
  name: string;
}

export interface Project {
  id: number;
  categoryId: number;
  name: string;
}

const PROJECT_COLUMNS = "id, category_id AS categoryId, name";

export async function listCategories(db: D1Database): Promise<Category[]> {
  return (await db.prepare("SELECT id, name FROM categories ORDER BY id").all<Category>()).results;
}

export async function listProjects(db: D1Database, categoryId: number): Promise<Project[]> {
  const { results } = await db
    .prepare(`SELECT ${PROJECT_COLUMNS} FROM projects WHERE category_id = ? ORDER BY id`)
    .bind(categoryId)
    .all<Project>();
  return results;
}

export function getProject(db: D1Database, id: number): Promise<Project | null> {
  return db.prepare(`SELECT ${PROJECT_COLUMNS} FROM projects WHERE id = ?`).bind(id).first<Project>();
}

/** Returns the existing category if the name is taken, ignoring case. */
export async function createCategory(db: D1Database, name: string, now: number): Promise<Category> {
  const clean = cleanName(name);
  await db
    .prepare("INSERT INTO categories (name, created_at) VALUES (?, ?) ON CONFLICT DO NOTHING")
    .bind(clean, now)
    .run();
  const category = await db
    .prepare("SELECT id, name FROM categories WHERE name = ?")
    .bind(clean)
    .first<Category>();
  return category!;
}

/** Returns the existing project if the category already has one with this name, ignoring case. */
export async function createProject(
  db: D1Database,
  categoryId: number,
  name: string,
  now: number,
): Promise<Project> {
  const clean = cleanName(name);
  await db
    .prepare(
      `INSERT INTO projects (category_id, name, created_at)
       SELECT id, ?, ? FROM categories WHERE id = ? ON CONFLICT DO NOTHING`,
    )
    .bind(clean, now, categoryId)
    .run();
  const project = await db
    .prepare(`SELECT ${PROJECT_COLUMNS} FROM projects WHERE category_id = ? AND name = ?`)
    .bind(categoryId, clean)
    .first<Project>();
  if (!project) throw new ValidationError("category_not_found");
  return project;
}
