CREATE TABLE `login_failure_window` (
	`keyHash` varchar(64) NOT NULL,
	`failures` int NOT NULL DEFAULT 0,
	`firstFailureAt` bigint NOT NULL,
	`lockedUntil` bigint NOT NULL DEFAULT 0,
	`lockLevel` int NOT NULL DEFAULT 0,
	`expiresAt` bigint NOT NULL,
	CONSTRAINT `login_failure_window_keyHash` PRIMARY KEY(`keyHash`)
);
--> statement-breakpoint
CREATE TABLE `worker_heartbeat` (
	`id` varchar(64) NOT NULL,
	`buildId` varchar(128) NOT NULL,
	`statusJson` json NOT NULL,
	`updatedAt` timestamp(3) NOT NULL DEFAULT (now()),
	CONSTRAINT `worker_heartbeat_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `dataflow_dataset_artifact` MODIFY COLUMN `format` enum('inline_json','json','parquet','csv','ndjson') NOT NULL DEFAULT 'inline_json';--> statement-breakpoint
CREATE INDEX `login_failure_expiry_idx` ON `login_failure_window` (`expiresAt`);--> statement-breakpoint
CREATE INDEX `worker_build_time_idx` ON `worker_heartbeat` (`buildId`,`updatedAt`);