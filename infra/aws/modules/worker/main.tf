# The throwaway worker: a container that starts for one job, on a machine of its own (Fargate),
# and is gone afterwards. It costs nothing while no job runs. It opens files that strangers made,
# so it is given nothing worth stealing.
# On another provider: the same image; the few lines that start it are rewritten.

resource "aws_ecs_cluster" "this" {
  name = "${var.name}-worker"
}

resource "aws_cloudwatch_log_group" "this" {
  name              = "/briefrender/${var.name}/worker"
  retention_in_days = var.log_days
}

# Lets nobody in. HTTPS out has to stay open to the whole internet: Fargate fetches the image that
# way, and closing it takes paid private endpoints. So a hostile file could send out what is in
# its own job, but there are no keys and no other job's files to find.
resource "aws_security_group" "this" {
  name        = "${var.name}-worker"
  description = "Throwaway workers: nobody in, HTTPS out"
  vpc_id      = var.vpc_id
}

resource "aws_vpc_security_group_egress_rule" "https" {
  security_group_id = aws_security_group.this.id
  description       = "Fetch the image, and the job's files through expiring links"
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
}

# Used by Amazon to fetch the image and write the log. The container itself never gets it.
resource "aws_iam_role" "starter" {
  name = "${var.name}-worker-starter"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy_attachment" "starter" {
  role       = aws_iam_role.starter.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

resource "aws_ecs_task_definition" "this" {
  family                   = "${var.name}-worker"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 4096 # 4 processors
  memory                   = 8192 # 8 GB
  execution_role_arn       = aws_iam_role.starter.arn
  # There is no task_role_arn on purpose: the container has no rights in AWS at all.

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "ARM64"
  }

  volume {
    name = "tmp"
  }

  container_definitions = jsonencode([{
    name      = "worker"
    image     = var.image
    essential = true
    # Whoever starts a job gives the command. Without one it prints the usage and ends.
    user                   = "node"
    readonlyRootFilesystem = true
    mountPoints            = [{ sourceVolume = "tmp", containerPath = "/tmp", readOnly = false }]
    linuxParameters = {
      initProcessEnabled = true
      capabilities       = { drop = ["ALL"] }
    }
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.this.name
        awslogs-region        = var.region
        awslogs-stream-prefix = "job"
      }
    }
  }])
}
