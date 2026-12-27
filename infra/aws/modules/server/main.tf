# One small server that runs the app's container. Nobody can connect to it from the internet: a
# person reaches it through Amazon's own tunnel (Session Manager), after signing in to AWS.
# On another provider: any Linux server with Docker, and the same image.

locals {
  # Asks Amazon for the newest system image. See `ignore_changes` below.
  system_image_parameter = "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64"
  secret_prefix          = "/briefrender/${var.name}/app"
}

data "aws_ssm_parameter" "system_image" {
  name = local.system_image_parameter
}

resource "aws_cloudwatch_log_group" "this" {
  name              = "/briefrender/${var.name}/app"
  retention_in_days = var.log_days
}

# Which image to run. It is looked up at each start, so a new version needs a restart of the app
# and not a new server.
resource "aws_ssm_parameter" "image" {
  name  = "/briefrender/${var.name}/app-image"
  type  = "String"
  value = var.image
}

# Empty places for the app's secrets. A person fills them in, so that no secret passes through
# Terraform, its state or this repository.
resource "aws_secretsmanager_secret" "app" {
  for_each = var.secret_names
  name     = "${local.secret_prefix}/${each.key}"

  # Amazon keeps a deleted secret for a while and refuses a new one with its name until then.
  # Staging is removed and made again, so there it is deleted at once.
  recovery_window_in_days = var.is_protected ? 30 : 0
}

# --- What the server may do ---

resource "aws_iam_role" "this" {
  name = "${var.name}-server"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ec2.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_instance_profile" "this" {
  name = "${var.name}-server"
  role = aws_iam_role.this.name
}

# Lets people in through Session Manager.
resource "aws_iam_role_policy_attachment" "session_manager" {
  role       = aws_iam_role.this.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

resource "aws_iam_role_policy" "app" {
  name = "app"
  role = aws_iam_role.this.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = concat([
      {
        Sid      = "SignInToTheImageStore"
        Effect   = "Allow"
        Action   = "ecr:GetAuthorizationToken"
        Resource = "*" # AWS offers nothing narrower for this one.
      },
      {
        Sid      = "FetchTheAppsImage"
        Effect   = "Allow"
        Action   = ["ecr:BatchCheckLayerAvailability", "ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer"]
        Resource = var.image_repository_arn
      },
      {
        Sid      = "ReadWhichImageToRun"
        Effect   = "Allow"
        Action   = "ssm:GetParameter"
        Resource = aws_ssm_parameter.image.arn
      },
      {
        Sid      = "WriteItsLog"
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "${aws_cloudwatch_log_group.this.arn}:*"
      },
      {
        # No right to delete: nothing in the app deletes a file yet.
        Sid      = "KeepProjectFiles"
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:PutObject"]
        Resource = "${var.files_bucket_arn}/*"
      },
      {
        # Without this, asking for a file that is not there says "forbidden", not "missing".
        Sid      = "SeeWhichProjectFilesExist"
        Effect   = "Allow"
        Action   = "s3:ListBucket"
        Resource = var.files_bucket_arn
      },
      {
        # It can add tracking records but not read them back.
        Sid      = "AddTrackingRecords"
        Effect   = "Allow"
        Action   = "s3:PutObject"
        Resource = "${var.records_bucket_arn}/*"
      },
      {
        Sid       = "StartWorkers"
        Effect    = "Allow"
        Action    = "ecs:RunTask"
        Resource  = "${var.worker.task_definition_arn_without_revision}:*"
        Condition = { ArnEquals = { "ecs:cluster" = var.worker.cluster_arn } }
      },
      {
        Sid       = "FollowAndStopWorkers"
        Effect    = "Allow"
        Action    = ["ecs:DescribeTasks", "ecs:StopTask"]
        Resource  = "*"
        Condition = { ArnEquals = { "ecs:cluster" = var.worker.cluster_arn } }
      },
      {
        Sid       = "HandWorkersTheirStarterRole"
        Effect    = "Allow"
        Action    = "iam:PassRole"
        Resource  = var.worker.starter_role_arn
        Condition = { StringEquals = { "iam:PassedToService" = "ecs-tasks.amazonaws.com" } }
      },
      ], length(var.secret_names) == 0 ? [] : [{
        Sid      = "ReadTheAppsSecrets"
        Effect   = "Allow"
        Action   = "secretsmanager:GetSecretValue"
        Resource = [for secret in aws_secretsmanager_secret.app : secret.arn]
    }])
  })
}

# --- Network ---

resource "aws_security_group" "this" {
  name        = "${var.name}-server"
  description = "The server: nobody in, HTTPS out"
  vpc_id      = var.vpc_id
}

resource "aws_vpc_security_group_egress_rule" "https" {
  security_group_id = aws_security_group.this.id
  description       = "AWS, system updates, and the AI and voice services"
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
}

# --- The server itself ---

resource "aws_instance" "this" {
  ami                         = data.aws_ssm_parameter.system_image.insecure_value
  instance_type               = var.instance_type
  subnet_id                   = var.subnet_id
  vpc_security_group_ids      = [aws_security_group.this.id]
  iam_instance_profile        = aws_iam_instance_profile.this.name
  associate_public_ip_address = true # Its way out. The security group still lets nobody in.
  tags                        = { Name = "${var.name}-server" }

  # setup.sh, with the values it needs written above it.
  user_data = join("\n", [
    "#!/bin/bash",
    "REGION='${var.region}'",
    "IMAGE_PARAMETER='${aws_ssm_parameter.image.name}'",
    "SECRET_PREFIX='${local.secret_prefix}'",
    "SECRET_NAMES='${join(" ", sort(var.secret_names))}'",
    "LOG_GROUP='${aws_cloudwatch_log_group.this.name}'",
    "START_APP_BASE64='${filebase64("${path.module}/start-app.sh")}'",
    "UPDATE_SYSTEM_BASE64='${filebase64("${path.module}/update-system.sh")}'",
    file("${path.module}/setup.sh"),
  ])
  # The setup runs only once, so a change in it needs a new server. That empties the server's disk.
  user_data_replace_on_change = true

  # Slower when busy for long, instead of a surprise on the bill.
  credit_specification {
    cpu_credits = "standard"
  }

  root_block_device {
    volume_type = "gp3"
    volume_size = 20
    encrypted   = true
  }

  # Asks for a token before it hands out the server's AWS rights, which stops a common attack.
  metadata_options {
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
  }

  lifecycle {
    # Amazon publishes a new system image every few weeks. The server updates itself every night,
    # so that is no reason to replace it.
    ignore_changes = [ami]
  }

  # The setup runs once, at the first start, so its rights and its way out must be there by then.
  depends_on = [
    aws_iam_role_policy.app,
    aws_iam_role_policy_attachment.session_manager,
    aws_vpc_security_group_egress_rule.https,
  ]
}
