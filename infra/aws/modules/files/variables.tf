variable "bucket_name" {
  description = "Must be unique among all buckets of all AWS customers."
  type        = string
}

variable "expire_after_days" {
  description = "Delete every file this many days after it was written. Null keeps files."
  type        = number
  default     = null
}

variable "keep_deleted_days" {
  description = "How long a deleted or overwritten file can still be brought back."
  type        = number
  default     = 30
}

variable "extra_policy_statements" {
  description = "More rules for the bucket's policy, such as letting an AWS service write to it."
  type        = any
  default     = []
}
