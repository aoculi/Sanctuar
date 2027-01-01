CREATE TABLE `server_secrets` (
	`name` text PRIMARY KEY NOT NULL,
	`value` blob NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `users` ADD `auth_scheme` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
-- The extension uses kdf_salt when hkdf_salt is missing. Store that choice, so
-- that changing kdf_salt with a new password does not change the vault keys.
UPDATE `users` SET `hkdf_salt` = `kdf_salt` WHERE `hkdf_salt` IS NULL;
