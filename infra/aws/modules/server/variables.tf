variable "name" {
  type = string
}

variable "region" {
  type = string
}

variable "vpc_id" {
  type = string
}

variable "subnet_id" {
  type = string
}

variable "instance_type" {
  description = "Must have an ARM processor (a \"g\" after the number), like the image."
  type        = string
}

variable "image" {
  type = string
}

variable "image_repository_arn" {
  type = string
}

variable "secret_names" {
  description = "Settings that the app reads from its environment and that must stay secret."
  type        = set(string)
}

variable "files_bucket_arn" {
  type = string
}

variable "records_bucket_arn" {
  type = string
}

variable "worker" {
  description = "The throwaway workers that the server may start."
  type = object({
    cluster_arn                          = string
    task_definition_arn_without_revision = string
    starter_role_arn                     = string
  })
}

variable "log_days" {
  type = number
}

variable "is_protected" {
  description = "Keep deleted secrets for 30 days."
  type        = bool
}
