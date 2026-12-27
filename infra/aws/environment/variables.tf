variable "account_id" {
  description = "The number of the AWS account made for Briefrender. Any other account is refused."
  type        = string

  validation {
    condition     = can(regex("^[0-9]{12}$", var.account_id))
    error_message = "An AWS account number has 12 digits."
  }
}

variable "region" {
  description = "Where everything runs. us-west-2 is Oregon."
  type        = string
  default     = "us-west-2"
}

variable "environment" {
  description = "staging holds made-up data only and can be thrown away. production is protected against deletion."
  type        = string
  default     = "staging"

  validation {
    condition     = contains(["staging", "production"], var.environment)
    error_message = "Use staging or production."
  }
}

variable "app_image_tag" {
  description = "Which image to run: a tag that was pushed to the briefrender-app repository, such as a commit's id."
  type        = string
}

variable "app_secret_names" {
  description = "Settings that the app gets from Secrets Manager, such as BRIEFRENDER_DATABASE_URL. The app does not start before each has a value. Empty until the app saves its projects in PostgreSQL."
  type        = set(string)
  default     = []
}

# --- Sizes: change these to grow ---

variable "server_type" {
  description = "t4g.small has 2 processors and 2 GB of memory."
  type        = string
  default     = "t4g.small"
}

variable "database_type" {
  description = "db.t4g.micro has 2 processors and 1 GB of memory."
  type        = string
  default     = "db.t4g.micro"
}

variable "database_has_standby" {
  description = "A second copy of the database that takes over. It doubles the database's price."
  type        = bool
  default     = false
}

variable "database_backup_days" {
  description = "How far back the database can be restored, at most 35 days."
  type        = number
  default     = 7
}

variable "log_days" {
  type    = number
  default = 30
}
