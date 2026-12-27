output "cluster_arn" {
  value = aws_ecs_cluster.this.arn
}

output "task_definition_arn" {
  value = aws_ecs_task_definition.this.arn
}

# The family without a version number, so that the server may start every version of it.
output "task_definition_arn_without_revision" {
  value = aws_ecs_task_definition.this.arn_without_revision
}

output "starter_role_arn" {
  value = aws_iam_role.starter.arn
}

output "security_group_id" {
  value = aws_security_group.this.id
}

# Read by the safety tests.
output "has_aws_rights" {
  value = aws_ecs_task_definition.this.task_role_arn != null
}
