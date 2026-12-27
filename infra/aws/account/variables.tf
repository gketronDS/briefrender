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

variable "alert_email" {
  description = "Who hears about spending and about threats."
  type        = string
}

variable "monthly_budget_usd" {
  description = "An email goes out at 80% of this, and when the month is expected to pass it. It does not stop anything."
  type        = number
  default     = 60
}
