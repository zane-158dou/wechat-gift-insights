CREATE TABLE `team_usage` (
	`day` text NOT NULL,
	`account` text NOT NULL,
	`requests` integer NOT NULL,
	PRIMARY KEY(`day`, `account`)
);
