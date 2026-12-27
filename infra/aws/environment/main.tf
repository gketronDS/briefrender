# One whole environment. Each part is a module of its own, so that one can be replaced, or moved
# to another provider, without touching the others.

locals {
  name         = "briefrender-${var.environment}"
  is_protected = var.environment == "production"
}

# Made once for the account; see ../account.
data "aws_ecr_repository" "app" {
  name = "briefrender-app"
}

locals {
  image = "${data.aws_ecr_repository.app.repository_url}:${var.app_image_tag}"
}

module "network" {
  source = "../modules/network"
  name   = local.name
  region = var.region
}

module "database" {
  source         = "../modules/database"
  name           = local.name
  vpc_id         = module.network.vpc_id
  subnet_ids     = module.network.database_subnet_ids
  instance_class = var.database_type
  has_standby    = var.database_has_standby
  backup_days    = var.database_backup_days
  is_protected   = local.is_protected
}

module "files" {
  source      = "../modules/files"
  bucket_name = "${local.name}-files-${var.account_id}"
}

# Tracking records wait here until Langfuse collects them. They are apart from the customers'
# files, so that whoever collects them can be given this bucket and nothing else.
module "tracking_records" {
  source            = "../modules/files"
  bucket_name       = "${local.name}-tracking-${var.account_id}"
  expire_after_days = 30
  keep_deleted_days = 1
}

module "worker" {
  source   = "../modules/worker"
  name     = local.name
  region   = var.region
  vpc_id   = module.network.vpc_id
  image    = local.image
  log_days = var.log_days
}

module "server" {
  source               = "../modules/server"
  name                 = local.name
  region               = var.region
  vpc_id               = module.network.vpc_id
  subnet_id            = module.network.public_subnet_ids[0]
  instance_type        = var.server_type
  image                = local.image
  image_repository_arn = data.aws_ecr_repository.app.arn
  secret_names         = var.app_secret_names
  files_bucket_arn     = module.files.arn
  records_bucket_arn   = module.tracking_records.arn
  is_protected         = local.is_protected
  log_days             = var.log_days

  worker = {
    cluster_arn                          = module.worker.cluster_arn
    task_definition_arn_without_revision = module.worker.task_definition_arn_without_revision
    starter_role_arn                     = module.worker.starter_role_arn
  }
}

# --- The server, and nothing else, may talk to the database ---

resource "aws_vpc_security_group_egress_rule" "server_to_database" {
  security_group_id            = module.server.security_group_id
  referenced_security_group_id = module.database.security_group_id
  description                  = "PostgreSQL"
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}

resource "aws_vpc_security_group_ingress_rule" "database_from_server" {
  security_group_id            = module.database.security_group_id
  referenced_security_group_id = module.server.security_group_id
  description                  = "PostgreSQL"
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}
