CREATE TABLE `manifest_history` (
	`vault_id` text NOT NULL,
	`version` integer NOT NULL,
	`etag` text NOT NULL,
	`size` integer NOT NULL,
	`created_at` integer NOT NULL,
	`replaced_at` integer NOT NULL,
	`nonce` blob NOT NULL,
	`ciphertext` blob NOT NULL,
	PRIMARY KEY(`vault_id`, `version`),
	FOREIGN KEY (`vault_id`) REFERENCES `vaults`(`vault_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `manifest_lineage` (
	`vault_id` text NOT NULL,
	`version` integer NOT NULL,
	`etag` text NOT NULL,
	`fingerprint` blob NOT NULL,
	PRIMARY KEY(`vault_id`, `version`),
	FOREIGN KEY (`vault_id`) REFERENCES `vaults`(`vault_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_manifest_lineage_fingerprint` ON `manifest_lineage` (`vault_id`,`fingerprint`);