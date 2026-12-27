variable "name" {
  type = string
}

variable "vpc_id" {
  type = string
}

variable "subnet_ids" {
  type = list(string)
}

variable "instance_class" {
  type = string
}

variable "has_standby" {
  description = "Keep a second copy running that takes over. It doubles the price."
  type        = bool
}

variable "backup_days" {
  type = number
}

variable "is_protected" {
  description = "Refuse to delete the database, and keep a last copy when it is deleted after all."
  type        = bool
}
