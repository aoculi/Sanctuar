CREATE TABLE `device_pins` (
	`user_id` text NOT NULL,
	`pin_id` text NOT NULL,
	`proof_hash` text NOT NULL,
	`share` blob NOT NULL,
	`failed_attempts` integer DEFAULT 0 NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `pin_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`user_id`) ON UPDATE no action ON DELETE cascade
);
