-- A receipt says that a request was carried out, and that stays true after its project is deleted.
-- With the foreign key to projects, deleting a project forced deleting its receipts. An old create
-- request that a browser sends again would then find no receipt and make the deleted project again.
-- Now the receipt stays, and the repeat gets its first answer: the id of a project that is gone.
ALTER TABLE mutation_receipts DROP CONSTRAINT mutation_receipts_workspace_id_project_id_fkey;
-- That key also tied each receipt to a workspace that exists, so the workspace gets a key of its own.
ALTER TABLE mutation_receipts ADD FOREIGN KEY (workspace_id) REFERENCES workspaces (id);
