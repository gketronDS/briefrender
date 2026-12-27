# What one AWS account needs once, before any environment is built in it: a place for the app's
# images, a record of who did what, and emails about threats and spending.

locals {
  trail_name = "briefrender"
  trail_arn  = "arn:aws:cloudtrail:${var.region}:${var.account_id}:trail/${local.trail_name}"
}

# --- Safe defaults for everything made later ---

resource "aws_s3_account_public_access_block" "this" {
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_ebs_encryption_by_default" "this" {
  enabled = true
}

# --- The app's images ---

resource "aws_ecr_repository" "app" {
  name = "briefrender-app"
  # A tag always means the same image, so going back to an older tag really goes back.
  image_tag_mutability = "IMMUTABLE"

  image_scanning_configuration {
    scan_on_push = true
  }
}

resource "aws_ecr_lifecycle_policy" "app" {
  repository = aws_ecr_repository.app.name

  policy = jsonencode({
    rules = [{
      rulePriority = 1
      description  = "Keep the ten newest images"
      selection    = { tagStatus = "any", countType = "imageCountMoreThan", countNumber = 10 }
      action       = { type = "expire" }
    }]
  })
}

# --- Who did what in this account ---

module "activity_log" {
  source = "../modules/files"

  bucket_name       = "briefrender-activity-log-${var.account_id}"
  expire_after_days = 365

  extra_policy_statements = [
    {
      Sid       = "CloudTrailLooksAtTheBucket"
      Effect    = "Allow"
      Principal = { Service = "cloudtrail.amazonaws.com" }
      Action    = "s3:GetBucketAcl"
      Resource  = "arn:aws:s3:::briefrender-activity-log-${var.account_id}"
      Condition = { StringEquals = { "aws:SourceArn" = local.trail_arn } }
    },
    {
      Sid       = "CloudTrailWrites"
      Effect    = "Allow"
      Principal = { Service = "cloudtrail.amazonaws.com" }
      Action    = "s3:PutObject"
      Resource  = "arn:aws:s3:::briefrender-activity-log-${var.account_id}/AWSLogs/${var.account_id}/*"
      Condition = {
        StringEquals = {
          "aws:SourceArn" = local.trail_arn
          "s3:x-amz-acl"  = "bucket-owner-full-control"
        }
      }
    },
  ]
}

resource "aws_cloudtrail" "this" {
  name                       = local.trail_name
  s3_bucket_name             = module.activity_log.bucket
  is_multi_region_trail      = true
  enable_log_file_validation = true

  # CloudTrail refuses a bucket that does not let it write yet.
  depends_on = [module.activity_log]
}

# --- Threats ---

resource "aws_guardduty_detector" "this" {
  enable = true
}

resource "aws_sns_topic" "alerts" {
  name = "briefrender-alerts"
}

# AWS sends a mail with a link; no alert arrives before that link is opened.
resource "aws_sns_topic_subscription" "email" {
  topic_arn = aws_sns_topic.alerts.arn
  protocol  = "email"
  endpoint  = var.alert_email
}

resource "aws_sns_topic_policy" "alerts" {
  arn = aws_sns_topic.alerts.arn

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "ThreatRulePublishes"
      Effect    = "Allow"
      Principal = { Service = "events.amazonaws.com" }
      Action    = "sns:Publish"
      Resource  = aws_sns_topic.alerts.arn
      Condition = { ArnEquals = { "aws:SourceArn" = aws_cloudwatch_event_rule.threat.arn } }
    }]
  })
}

resource "aws_cloudwatch_event_rule" "threat" {
  name        = "briefrender-threat"
  description = "GuardDuty found something of medium severity or worse"

  event_pattern = jsonencode({
    source      = ["aws.guardduty"]
    detail-type = ["GuardDuty Finding"]
    detail      = { severity = [{ numeric = [">=", 4] }] }
  })
}

resource "aws_cloudwatch_event_target" "threat_email" {
  rule = aws_cloudwatch_event_rule.threat.name
  arn  = aws_sns_topic.alerts.arn
}

# --- Spending ---

resource "aws_budgets_budget" "monthly" {
  name         = "briefrender-monthly"
  budget_type  = "COST"
  time_unit    = "MONTHLY"
  limit_amount = tostring(var.monthly_budget_usd)
  limit_unit   = "USD"

  notification {
    notification_type          = "ACTUAL"
    comparison_operator        = "GREATER_THAN"
    threshold                  = 80
    threshold_type             = "PERCENTAGE"
    subscriber_email_addresses = [var.alert_email]
  }

  notification {
    notification_type          = "FORECASTED"
    comparison_operator        = "GREATER_THAN"
    threshold                  = 100
    threshold_type             = "PERCENTAGE"
    subscriber_email_addresses = [var.alert_email]
  }
}
