CREATE TABLE `workflow_test_scenario_run` (
	`id` varchar(36) NOT NULL,
	`scenarioId` varchar(36) NOT NULL,
	`scenarioRevision` int NOT NULL,
	`workflowId` varchar(36) NOT NULL,
	`flowType` enum('state','control','data') NOT NULL,
	`definitionVersion` int NOT NULL,
	`scenarioName` varchar(120) NOT NULL,
	`inputJson` longtext NOT NULL,
	`assertionsJson` longtext NOT NULL,
	`requestedByUserId` int NOT NULL,
	`runId` varchar(64),
	`resultJson` longtext,
	`createdAt` timestamp(3) NOT NULL DEFAULT (now()),
	CONSTRAINT `workflow_test_scenario_run_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `workflow_test_scenario` (
	`id` varchar(36) NOT NULL,
	`workflowId` varchar(36) NOT NULL,
	`name` varchar(120) NOT NULL,
	`revision` int NOT NULL DEFAULT 1,
	`inputJson` longtext NOT NULL,
	`assertionsJson` longtext NOT NULL,
	`createdByUserId` int NOT NULL,
	`updatedByUserId` int NOT NULL,
	`createdAt` timestamp(3) NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `workflow_test_scenario_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `workflow_test_scenario_run` ADD CONSTRAINT `wf_test_scenario_run_scenario_fk` FOREIGN KEY (`scenarioId`) REFERENCES `workflow_test_scenario`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `workflow_test_scenario_run` ADD CONSTRAINT `wf_test_scenario_run_workflow_fk` FOREIGN KEY (`workflowId`) REFERENCES `workflow`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `workflow_test_scenario` ADD CONSTRAINT `wf_test_scenario_workflow_fk` FOREIGN KEY (`workflowId`) REFERENCES `workflow`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `wf_test_scenario_run_workflow_version_idx` ON `workflow_test_scenario_run` (`workflowId`,`definitionVersion`,`createdAt`,`id`);--> statement-breakpoint
CREATE INDEX `wf_test_scenario_run_scenario_idx` ON `workflow_test_scenario_run` (`scenarioId`,`createdAt`,`id`);--> statement-breakpoint
CREATE INDEX `wf_test_scenario_workflow_updated_idx` ON `workflow_test_scenario` (`workflowId`,`updatedAt`,`id`);
