# Managed PostgreSQL. On another provider: any PostgreSQL 16, filled from a dump of this one. So
# only plain PostgreSQL is used here: no Aurora and no extension that only Amazon has.

resource "aws_db_subnet_group" "this" {
  name       = var.name
  subnet_ids = var.subnet_ids
}

resource "aws_security_group" "this" {
  name        = "${var.name}-database"
  description = "The database. Who may connect is set where the server and the database are joined."
  vpc_id      = var.vpc_id
}

resource "aws_db_parameter_group" "this" {
  name   = "${var.name}-postgres16"
  family = "postgres16"

  # Refuses a connection that is not encrypted. It is Amazon's default for this version; written
  # down so that it stays.
  parameter {
    name  = "rds.force_ssl"
    value = "1"
  }
}

resource "aws_db_instance" "this" {
  identifier     = var.name
  engine         = "postgres"
  engine_version = "16" # Amazon picks the newest 16.x and keeps it up to date.
  instance_class = var.instance_class
  multi_az       = var.has_standby

  # Without this, Amazon starts charging extra by itself when version 16 is out of support.
  engine_lifecycle_support = "open-source-rds-extended-support-disabled"

  storage_type          = "gp3"
  allocated_storage     = 20
  max_allocated_storage = 50 # Grows by itself up to here, so a full disk does not stop the app.
  storage_encrypted     = true

  db_name  = "briefrender"
  username = "briefrender_admin"
  # Amazon makes this password and keeps it in Secrets Manager, so it is never in Terraform's
  # state. It is for setting up the database; the app gets a user of its own.
  manage_master_user_password = true

  db_subnet_group_name   = aws_db_subnet_group.this.name
  parameter_group_name   = aws_db_parameter_group.this.name
  vpc_security_group_ids = [aws_security_group.this.id]
  publicly_accessible    = false

  # Backups run all the time: it can be restored to any moment in these days.
  backup_retention_period   = var.backup_days
  copy_tags_to_snapshot     = true
  deletion_protection       = var.is_protected
  skip_final_snapshot       = !var.is_protected
  final_snapshot_identifier = "${var.name}-final"

  # A new size stops the database for some minutes. Where customers are, Amazon waits for the
  # weekly maintenance window; elsewhere it happens at once.
  apply_immediately = !var.is_protected
}
